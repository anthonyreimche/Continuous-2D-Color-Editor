// Continuous 2D Colour Editor for Safelight
// Copyright (c) 2026 Anthony Reimche. MIT License.
//
// A continuous colour editor. Instead of eight fixed hue
// buckets, you drop points anywhere on a hue/saturation wheel; each point
// selects a smooth 2D region of colour (a disc on the chromaticity plane) and
// reshapes its hue, saturation and luminance. The per-pixel work runs on the GPU
// as a registered processing stage; the points are stored per photo in the
// develop param bag, so they save with the edit and undo/redo like any slider.
//
// Colour science is deliberately identical to Safelight's built-in HSL mixer:
// near-neutral pixels are protected, hue rotates in HSL, saturation is luminance-
// anchored, and luminance is a hue-preserving gain.
//
// The loader reads only `activate` and `deactivate`. The other named exports (wheel
// geometry and drawing, rgb2hsl) are there so index.test.mjs can import them.

const NAME = "Continuous 2D Colour Editor"; // safelight.json's name, which core shows
const STAGE_ID = "color2d-editor.color";
const PANEL_ID = "color2d-editor.panel";
const SLOT_ID = "color2d-editor.picker-overlay";
const MAX_POINTS = 8;
const TWO_PI = Math.PI * 2;

// Param-bag key helpers. Each point is three vec4 uniforms:
//   A = (targetHueTurns, targetSat, rangeNorm, softnessNorm)
//   B = (hueShift, satAdj, lumAdj, active)
//   C = (targetLightness, lightRangeNorm, 0, lightBandOn)
// C came in 1.2.0; a point saved before it has none, so its band is off.
const KA = (i) => `${STAGE_ID}.uCP${i}A`;
const KB = (i) => `${STAGE_ID}.uCP${i}B`;
const KC = (i) => `${STAGE_ID}.uCP${i}C`;
const KCOUNT = `${STAGE_ID}.uCPCount`;
const KSHOW = `${STAGE_ID}.uCPShow`;
const ZERO4 = [0, 0, 0, 0];
const NO_BAND = [0.5, 1, 0, 0];

// ---------------------------------------------------------------------------
// GPU processing stage
// ---------------------------------------------------------------------------

// Three vec4s per point, an active-count for the early-out, and the slot Show
// draws (-1 for none), which only api.develop.setViewValues sets. Built
// programmatically so the slot count stays in one place.
function buildUniforms() {
  const u = [];
  for (let i = 0; i < MAX_POINTS; i++) {
    u.push({ key: `uCP${i}A`, glslType: "vec4", default: [0, 0, 0, 0], label: `Point ${i + 1} selection` });
    u.push({ key: `uCP${i}B`, glslType: "vec4", default: [0, 0, 0, 0], label: `Point ${i + 1} adjustment` });
    u.push({ key: `uCP${i}C`, glslType: "vec4", default: [0, 0, 0, 0], label: `Point ${i + 1} lightness` });
  }
  u.push({ key: "uCPCount", glslType: "int", default: 0, label: "Points" });
  u.push({ key: "uCPShow", glslType: "float", default: -1, label: "Show" });
  return u;
}

// Format a JS number as a GLSL float literal (always with a decimal point).
function glslFloat(n) {
  let s = String(Math.round(n * 1e4) / 1e4);
  if (!s.includes(".") && !s.includes("e")) s += ".0";
  return s;
}

// Self-contained helpers (the compiler namespaces these names + the uniform
// keys, so nothing here collides with the core shader). The math mirrors the
// core applyHSL so the two tools feel the same. `neutral` (the neutral-protection
// threshold) and `lumGain` (luminance strength) are baked in from preferences —
// changing a pref re-registers the stage, which recompiles with the new values.
function buildHelpers(neutral, lumGain) {
  // smoothstep needs edge0 < edge1, so floor the threshold just above 0.
  const nThresh = glslFloat(Math.max(neutral, 0.002));
  const gain = glslFloat(lumGain);
  return `
vec3 c2d_rgb2hsl(vec3 c) {
  float mx = max(max(c.r, c.g), c.b);
  float mn = min(min(c.r, c.g), c.b);
  float h = 0.0, s = 0.0, l = (mx + mn) * 0.5, d = mx - mn;
  if (d > 1e-5) {
    s = l < 0.5 ? d / (mx + mn) : d / (2.0 - mx - mn);
    if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h /= 6.0;
  }
  return vec3(h, s, l);
}
float c2d_hue2rgb(float p, float q, float t) {
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}
vec3 c2d_hsl2rgb(vec3 hsl) {
  float h = hsl.x, s = hsl.y, l = hsl.z;
  if (s <= 1e-5) return vec3(l);
  float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
  float p = 2.0 * l - q;
  return vec3(c2d_hue2rgb(p, q, h + 1.0 / 3.0), c2d_hue2rgb(p, q, h), c2d_hue2rgb(p, q, h - 1.0 / 3.0));
}
float c2d_luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// How much one colour point selects a pixel. A = (targetHueTurns, targetSat,
// range, soft), B.w = active, C = (targetLightness, lightRange, 0, bandOn): a
// smooth disc on the chromaticity plane, narrowed to a lightness band while
// the band is on, both edges as soft as the point's smoothness.
float c2d_w(vec4 A, vec4 B, vec4 C, vec3 hsl, vec2 pPix) {
  if (B.w < 0.5) return 0.0; // inactive slot
  float ta = A.x * 6.28318530718;
  vec2 tPt = A.y * vec2(cos(ta), sin(ta));
  float range = max(A.z, 1e-3);
  float soft = clamp(A.w, 0.02, 1.0);
  float w = 1.0 - smoothstep(range * (1.0 - soft), range, length(pPix - tPt));
  if (C.w > 0.5) {
    float band = max(C.y, 1e-3);
    w *= 1.0 - smoothstep(band * (1.0 - soft), band, abs(hsl.z - C.x));
  }
  return w;
}

// Accumulates one point's (hue, sat, lum) offsets by its weight, and keeps the
// weight of the slot Show draws. No arrays / dynamic indexing — just an
// explicit call per slot, the most GLSL-portable form.
void c2d_pt(float slot, vec4 A, vec4 B, vec4 C, vec3 hsl, vec2 pPix, inout vec3 acc, inout float shown) {
  float w = c2d_w(A, B, C, hsl, pPix);
  acc += B.xyz * w;
  if (slot == uCPShow) shown = w;
}

vec3 c2d_apply(vec3 col) {
  if (uCPCount < 1) return col;
  // HSL is defined on the display range, so a colour past it is selected and
  // reshaped as its clipped self, and its excess is carried through after.
  vec3 cc = clamp(col, 0.0, 1.0);
  vec3 hsl = c2d_rgb2hsl(cc);
  float chromaW = smoothstep(0.0, ${nThresh}, hsl.y); // protect near-neutral pixels

  float pa = hsl.x * 6.28318530718;
  vec2 pPix = hsl.y * vec2(cos(pa), sin(pa)); // pixel on the chromaticity disc

  vec3 acc = vec3(0.0); // (hueShift, satAdj, lumAdj)
  float shown = 0.0;
  c2d_pt(0.0, uCP0A, uCP0B, uCP0C, hsl, pPix, acc, shown);
  c2d_pt(1.0, uCP1A, uCP1B, uCP1C, hsl, pPix, acc, shown);
  c2d_pt(2.0, uCP2A, uCP2B, uCP2C, hsl, pPix, acc, shown);
  c2d_pt(3.0, uCP3A, uCP3B, uCP3C, hsl, pPix, acc, shown);
  c2d_pt(4.0, uCP4A, uCP4B, uCP4C, hsl, pPix, acc, shown);
  c2d_pt(5.0, uCP5A, uCP5B, uCP5C, hsl, pPix, acc, shown);
  c2d_pt(6.0, uCP6A, uCP6B, uCP6C, hsl, pPix, acc, shown);
  c2d_pt(7.0, uCP7A, uCP7B, uCP7C, hsl, pPix, acc, shown);
  if (uCPShow >= 0.0) return vec3(shown * chromaW);
  if (chromaW < 1e-4 || acc == vec3(0.0)) return col; // no point moves this colour: keep its range

  float hueShift = acc.x * chromaW;
  float satAdj   = acc.y * chromaW;
  float lumAdj   = acc.z * chromaW;

  hsl.x = fract(hsl.x + hueShift * (30.0 / 360.0)); // hue rotates in HSL
  vec3 rgb = c2d_hsl2rgb(hsl);
  if (abs(satAdj) > 1e-4) {                          // perceptual saturation
    float L = c2d_luma(rgb);
    rgb = mix(vec3(L), rgb, clamp(1.0 + satAdj, 0.0, 2.0));
  }
  rgb = col + (rgb - cc);
  if (abs(lumAdj) > 1e-4) rgb *= max(1.0 + lumAdj * ${gain}, 0.0); // hue-preserving luminance
  return rgb;
}
`;
}

const STAGE_GLSL = `c = c2d_apply(c);`;

// Default tuning (also the Preferences defaults): gain 0.6, threshold 0.10 — the
// same constants the core HSL mixer uses.
const DEFAULT_LUM_STRENGTH = 60; // → gain 0.60
// Past 100 a Luminance of -100 would drive the gain below zero; a value saved
// before the cap is read as 100.
const MAX_LUM_STRENGTH = 100;
const DEFAULT_NEUTRAL_PROTECT = 10; // → threshold 0.10
// New-point selection defaults (also the Preferences defaults). These map the
// same way the per-point Range/Smoothness sliders do: range = v/100 * 1.5, soft = v/100.
const DEFAULT_RANGE = 40; // → disc radius 0.60
const DEFAULT_SMOOTH = 50; // → softness 0.50
// At 100 a point selects every lightness, as every point did before 1.2.0.
const DEFAULT_LIGHT_RANGE = 100;
// What a new point does once all MAX_POINTS are used, from the wheel and the
// image alike.
const WHEN_FULL_IGNORE = "ignore";
const WHEN_FULL_RETARGET = "retarget";

export function buildStage(lumGain, neutral) {
  return {
    id: STAGE_ID,
    name: NAME,
    phase: "display-adjust",
    priority: 10, // colour-shape first, before creative effects (vignette/grain)
    // The display's own space: the host adds no clip ahead of the stage, so
    // every colour keeps its range.
    space: { encoding: "perceptual" },
    glsl: STAGE_GLSL,
    helpers: buildHelpers(neutral, lumGain),
    uniforms: buildUniforms(),
    dormantWhen: { uCPCount: 0 },
  };
}

// ---------------------------------------------------------------------------
// Wheel rendering (HSL guide; the radius IS saturation, matching selection)
// ---------------------------------------------------------------------------

// The stage selects on HSL saturation, which gives full chroma at lightness 0.5.
// Every wheel position is drawn at that lightness so the colour under a point is
// the colour it selects (HSV at V = 1 would read as HSL saturation 1 everywhere).
const WHEEL_LIGHTNESS = 0.5;

function hue2rgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

// HSL (each 0..1) -> sRGB bytes; the same maths as the stage's c2d_hsl2rgb.
function hslToRgb(h, s, l) {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const byte = (t) => Math.round(hue2rgb(p, q, t) * 255);
  return [byte(h + 1 / 3), byte(h), byte(h - 1 / 3)];
}

// `size` is the canvas's device-pixel backing-store size (CSS size × dpr), so the
// wheel stays crisp on HiDPI. The rim alpha feathers over ~1.5px centred on the
// edge, so the circle reads as smooth/round instead of a jagged pixel staircase.
// The rim stroke is Colour Grading's: rgba(0,0,0,0.4), one layout pixel wide.
export function drawWheel(canvas, size, dpr = 1) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const r0 = size / 2;
  const aa = 1.5 / r0; // anti-aliased rim width, in normalized-radius units
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - r0 + 0.5) / r0;
      const dy = (y - r0 + 0.5) / r0;
      const rad = Math.hypot(dx, dy);
      const idx = (y * size + x) * 4;
      if (rad > 1 + aa) { d[idx + 3] = 0; continue; }
      let ang = Math.atan2(dy, dx);
      if (ang < 0) ang += TWO_PI;
      const [rr, gg, bb] = hslToRgb(ang / TWO_PI, Math.min(rad, 1), WHEEL_LIGHTNESS);
      const alpha = Math.min(1, Math.max(0, (1 + aa - rad) / (2 * aa)));
      d[idx] = rr; d[idx + 1] = gg; d[idx + 2] = bb;
      d[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  ctx.beginPath();
  ctx.arc(r0, r0, r0 - dpr / 2, 0, TWO_PI);
  ctx.strokeStyle = "rgba(0,0,0,0.4)";
  ctx.lineWidth = dpr;
  ctx.stroke();
}

// sRGB (0..1) -> HSL. Matches the shader's rgb2hsl so a colour picked off the
// image lands at the same wheel position the stage selects.
export function rgb2hsl(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (mx + mn) / 2;
  const d = mx - mn;
  if (d > 1e-5) {
    s = l < 0.5 ? d / (mx + mn) : d / (2 - mx - mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

// ---------------------------------------------------------------------------
// Wheel geometry (pure, so the hit tests run without a DOM)
// ---------------------------------------------------------------------------

const HIT_RADIUS = 11; // layout px, a little past the selected puck's 8px halo

// Where a point's marker sits in a wheel box `size` across. `a` is the point's A
// vec4: (hueTurns, sat, ...). Hue runs clockwise from the right, as on Colour
// Grading's wheels.
export function wheelMarkerPos(a, size) {
  const ang = a[0] * TWO_PI;
  const r = Math.min(a[1], 1) * (size / 2);
  return { x: size / 2 + r * Math.cos(ang), y: size / 2 + r * Math.sin(ang) };
}

// Pointer position in the wheel box's layout pixels. Interface scale puts CSS
// `zoom` on <body>, so clientX and getBoundingClientRect() are zoomed visual
// pixels while the markers stay in layout pixels: a raw `clientX - rect.left` is
// off by the zoom. The rendered box size over its layout size is that zoom (1 at
// 100%); pointToHS and the eyedropper already compensate the same way.
export function wheelPointerPos(rect, size, clientX, clientY) {
  return {
    x: ((clientX - rect.left) * size) / rect.width,
    y: ((clientY - rect.top) * size) / rect.height,
  };
}

// Slot of the first point whose marker is under the pointer, or -1.
export function hitWheelPoint(points, rect, size, clientX, clientY) {
  const at = wheelPointerPos(rect, size, clientX, clientY);
  for (const { slot, a } of points) {
    const p = wheelMarkerPos(a, size);
    if (Math.hypot(at.x - p.x, at.y - p.y) <= HIT_RADIUS) return slot;
  }
  return -1;
}

// Minimal shared store so the panel's Pick button and the canvas overlay agree on
// picker mode + the selected point (React is external; no zustand to import).
function makeStore(initial) {
  let state = initial;
  const subs = new Set();
  return {
    get: () => state,
    set: (patch) => { state = { ...state, ...patch }; subs.forEach((f) => f()); },
    subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  };
}

// ---------------------------------------------------------------------------
// Extension entry
// ---------------------------------------------------------------------------

let _settingsUnsub = null;
let _retimer = null; // debounce timer for stage re-bake
let _pickUnsub = null;
let _showUnsubs = [];
let _dropShow = null;
const _pickTimers = new Set();

// A warm pick lands in about a second. Right after a photo opens with a cold
// shader cache, core can hold a sample behind its program builds for minutes,
// or never answer it, so a pick past PICK_GIVE_UP_MS is dropped: a point
// appearing long after the click would land on a photo the user has moved on
// from.
const PICK_SLOW_MS = 1500;
const PICK_GIVE_UP_MS = 30000;
const PICK_NOTICE_HOLD_MS = 4000;
const GAVE_UP = Symbol("gave up");
const PICK_WAITING = "Reading the colour you picked. Right after a photo opens this can take a while.";
const PICK_STUCK = "Your pick didn't land: the photo is still building its adjustments. Pick again in a moment.";
const PICK_UNREADABLE = "No colour to read there. Pick on the photo once it has loaded.";
const PICK_NEUTRAL = "That spot is too close to grey to select. Pick a more colourful one.";
const PICK_FULL = "All {max} points are in use. Double-click one on the wheel to remove it.";

function later(ms, fn) {
  const id = setTimeout(() => { _pickTimers.delete(id); fn(); }, ms);
  _pickTimers.add(id);
  return id;
}

function cancel(id) {
  clearTimeout(id);
  _pickTimers.delete(id);
}

export function activate(api) {
  const React = api.react;
  const h = React.createElement;
  const { Panel, Slider, PickerIcon } = api.components;
  const { Button, Section, Stack, Row, Badge, ColourField, ColourSwatches } = api.ui;
  const useDevelopStore = api.stores.useDevelopStore;

  // ---- engine tuning (global preferences, baked into the stage GLSL) ----
  const readTuning = () => ({
    lumGain: Math.min(api.settings.get("lumStrength", DEFAULT_LUM_STRENGTH), MAX_LUM_STRENGTH) / 100,
    neutral: api.settings.get("neutralProtect", DEFAULT_NEUTRAL_PROTECT) / 100,
  });

  // The Preferences slider shows the stored number, so a value saved before the
  // cap is stored back at it.
  const capLumStrength = () => {
    if (api.settings.get("lumStrength", DEFAULT_LUM_STRENGTH) > MAX_LUM_STRENGTH) {
      api.settings.set("lumStrength", MAX_LUM_STRENGTH);
    }
  };
  capLumStrength();

  let cur = readTuning();
  api.registerProcessingStage(buildStage(cur.lumGain, cur.neutral));

  api.registerSettings({
    title: NAME, // core titles a section without one by the extension's id
    order: 61, // just after the built-in HSL section
    keywords: ["color", "colour", "2d", "luminance", "neutral", "protect"],
    fields: [
      {
        key: "lumStrength",
        label: "Luminance strength",
        hint: "How hard the Luminance slider lifts or drops brightness. 60 matches the built-in HSL mixer; at 100, Luminance -100 reaches black.",
        type: "number",
        default: DEFAULT_LUM_STRENGTH,
        min: 0,
        max: MAX_LUM_STRENGTH,
        step: 5,
      },
      {
        key: "neutralProtect",
        label: "Neutral protection",
        hint: "Pixels below this saturation (%) are treated as neutral and left untouched, so greys aren't tinted. 10 matches the built-in HSL mixer.",
        type: "number",
        default: DEFAULT_NEUTRAL_PROTECT,
        min: 0,
        max: 30,
        step: 1,
      },
      {
        key: "defaultRange",
        label: "Default range",
        hint: "The Range a new point starts with: how wide a region of colour it selects.",
        type: "number",
        default: DEFAULT_RANGE,
        min: 5,
        max: 100,
        step: 5,
      },
      {
        key: "defaultSmooth",
        label: "Default smoothness",
        hint: "The Smoothness a new point starts with: how soft its selection's edge is.",
        type: "number",
        default: DEFAULT_SMOOTH,
        min: 2,
        max: 100,
        step: 1,
      },
      {
        key: "defaultLightRange",
        label: "Default lightness range",
        hint: "The Lightness range a new point starts with: how far from its colour's lightness it still selects. 100 selects every lightness.",
        type: "number",
        default: DEFAULT_LIGHT_RANGE,
        min: 5,
        max: 100,
        step: 5,
      },
      {
        key: "whenFull",
        label: "When all points are used",
        hint: `What clicking the wheel or picking from the image does once all ${MAX_POINTS} points are in use.`,
        type: "select",
        default: WHEN_FULL_IGNORE,
        options: [
          { value: WHEN_FULL_IGNORE, label: "Add nothing" },
          { value: WHEN_FULL_RETARGET, label: "Move the selected point" },
        ],
      },
    ],
  });

  // Re-bake the stage when a tuning pref changes. The number fields are sliders
  // that fire per drag-tick, so debounce — a shader recompile per tick would jank.
  _settingsUnsub = api.settings.onChange((key) => {
    if (key !== "lumStrength" && key !== "neutralProtect") return;
    if (key === "lumStrength") capLumStrength();
    if (_retimer) clearTimeout(_retimer);
    _retimer = setTimeout(() => {
      _retimer = null;
      const next = readTuning();
      if (next.lumGain === cur.lumGain && next.neutral === cur.neutral) return;
      cur = next;
      api.registerProcessingStage(buildStage(cur.lumGain, cur.neutral));
    }, 150);
  });

  // ---- param-bag accessors (per photo, undoable) ----
  const readA = (bag, i) => bag[KA(i)] || ZERO4;
  const readB = (bag, i) => bag[KB(i)] || ZERO4;
  const readC = (bag, i) => bag[KC(i)] || NO_BAND;
  // A lightness band `range` (0..1) wide around `lightness`; at 1 it is off.
  const band = (lightness, range) => (range >= 1 ? [lightness, 1, 0, 0] : [lightness, range, 0, 1]);

  function writeSlots(patch) {
    // Recompute the active count from the freshest state plus this patch, so
    // the shader's early-out stays correct.
    const bag = useDevelopStore.getState().paramBag;
    let count = 0;
    for (let i = 0; i < MAX_POINTS; i++) {
      const b = patch[KB(i)] || readB(bag, i);
      if (b[3] >= 0.5) count++;
    }
    useDevelopStore.getState().setDynParams({ ...patch, [KCOUNT]: count });
  }

  // The History rail truncates past about 30 characters, so a step leads with its
  // action; History's tooltip names the tool from the stage.
  const commit = (label) => void useDevelopStore.getState().commitEdit(label);

  // Only the keys the photo holds: writing zeros for absent keys is a change, so
  // a never-edited photo would gain a step that changes nothing.
  function clearAll() {
    const bag = useDevelopStore.getState().paramBag;
    const patch = {};
    for (let i = 0; i < MAX_POINTS; i++) {
      for (const key of [KA(i), KB(i), KC(i)]) if (bag[key] !== undefined) patch[key] = ZERO4;
    }
    if (bag[KCOUNT] !== undefined) patch[KCOUNT] = 0;
    if (Object.keys(patch).length === 0) return;
    useDevelopStore.getState().setDynParams(patch);
    commit("Reset colour points");
  }

  // ---- shared UI state (picker mode + selected point) ----
  const ui = makeStore({ picking: false, selected: -1, showing: false });
  function usePicker() {
    const [, bump] = React.useState(0);
    React.useEffect(() => ui.subscribe(() => bump((n) => n + 1)), []);
    return ui.get();
  }

  // The Pick button and the wheel's tooltip follow "When all points are used".
  function useWhenFullSetting() {
    const [, bump] = React.useState(0);
    React.useEffect(() => api.settings.onChange((key) => {
      if (key === "whenFull") bump((n) => n + 1);
    }), []);
  }

  const retargetsWhenFull = () => api.settings.get("whenFull", WHEN_FULL_IGNORE) === WHEN_FULL_RETARGET;
  const freeSlot = (bag) => {
    for (let i = 0; i < MAX_POINTS; i++) if (readB(bag, i)[3] < 0.5) return i;
    return -1;
  };
  const isActive = (bag, i) => i >= 0 && readB(bag, i)[3] >= 0.5;
  // The point the panel shows as selected: the chosen one, else the first.
  const selectedSlot = (bag) => {
    const chosen = ui.get().selected;
    if (isActive(bag, chosen)) return chosen;
    for (let i = 0; i < MAX_POINTS; i++) if (isActive(bag, i)) return i;
    return -1;
  };

  // Put a point at a colour (hue turns, saturation, lightness): a free slot
  // with the user's default selection style, or, once every slot is used and
  // the preference asks for it, the selected point. Returns the slot written and
  // its history label, or null when nothing was written.
  function placePoint(hue, sat, lightness) {
    const bag = useDevelopStore.getState().paramBag;
    const free = freeSlot(bag);
    if (free >= 0) {
      const range = (api.settings.get("defaultRange", DEFAULT_RANGE) / 100) * 1.5;
      const soft = api.settings.get("defaultSmooth", DEFAULT_SMOOTH) / 100;
      const lightRange = api.settings.get("defaultLightRange", DEFAULT_LIGHT_RANGE) / 100;
      writeSlots({
        [KA(free)]: [hue, sat, range, soft],
        [KB(free)]: [0, 0, 0, 1],
        [KC(free)]: band(lightness, lightRange),
      });
      ui.set({ selected: free });
      return { slot: free, label: "Add colour point" };
    }
    const sel = selectedSlot(bag);
    if (!retargetsWhenFull() || sel < 0) return null;
    writeSlots(retarget(bag, sel, hue, sat, lightness));
    return { slot: sel, label: "Move colour point" };
  }

  // The patch that moves point `i` to a colour, keeping its selection style.
  function retarget(bag, i, hue, sat, lightness) {
    const a = readA(bag, i);
    const c = readC(bag, i);
    return { [KA(i)]: [hue, sat, a[2], a[3]], [KC(i)]: [lightness, c[1], c[2], c[3]] };
  }

  function removePoint(i) {
    const bag = useDevelopStore.getState().paramBag;
    writeSlots({ [KA(i)]: ZERO4, [KB(i)]: ZERO4, ...(bag[KC(i)] !== undefined ? { [KC(i)]: ZERO4 } : {}) });
    commit("Remove colour point");
    ui.set({ selected: -1 });
  }

  // Show draws the selected point's selection in the live view while the photo
  // has that point; the value never reaches the edit.
  let shown = null;
  function syncShow() {
    const bag = useDevelopStore.getState().paramBag;
    const sel = selectedSlot(bag);
    const want = ui.get().showing && sel >= 0 ? sel : null;
    if (want === shown) return;
    shown = want;
    api.develop.setViewValues(want === null ? null : { [KSHOW]: want });
  }
  _showUnsubs = [ui.subscribe(syncShow), useDevelopStore.subscribe(syncShow)];
  _dropShow = () => api.develop.setViewValues(null);

  // A new point has nowhere to go: Pick is off.
  const pickBlocked = (bag) => freeSlot(bag) < 0 && !(retargetsWhenFull() && selectedSlot(bag) >= 0);

  // Ends the pick once the point just placed has used the last place a new one
  // could go, from the wheel or the image alike.
  const endPickIfBlocked = () => {
    if (ui.get().picking && pickBlocked(useDevelopStore.getState().paramBag)) ui.set({ picking: false });
  };

  // Every pick the user is waiting on shares one notice, and a run of picks that
  // give up shares one warning. A pick that adds nothing replaces the previous
  // pick's reason, so repeated picks keep one bar.
  let picksWaiting = 0;
  let waitingNotice = null;
  let waitingHold = null;
  let stuckNotice = null;
  let reasonNotice = null;
  // The notices keep their English here and are translated each time they show.
  const say = (message) => api.i18n.t(message, { max: MAX_POINTS });
  const tell = (message, tone = "info") => api.ui.notify({ message: say(message), tone });
  const dropReason = () => { if (reasonNotice) { reasonNotice.close(); reasonNotice = null; } };
  const tellReason = (message) => { dropReason(); reasonNotice = tell(message); };

  // Core takes an info notice down AUTO_DISMISS_MS (6 s) after it was shown or
  // last updated, and a wait can run to PICK_GIVE_UP_MS, so the waiting notice is
  // updated in place before core's timer runs out.
  const holdWaitingNotice = () => {
    waitingHold = later(PICK_NOTICE_HOLD_MS, () => {
      if (!waitingNotice) return;
      waitingNotice.update({ message: say(PICK_WAITING) });
      holdWaitingNotice();
    });
  };
  const showWaitingNotice = () => {
    if (waitingNotice) return;
    waitingNotice = tell(PICK_WAITING);
    holdWaitingNotice();
  };
  const closeWaitingNotice = () => {
    if (!waitingNotice) return;
    cancel(waitingHold);
    waitingNotice.close();
    waitingNotice = null;
  };

  function addPointAt(hue, sat, lightness) {
    const placed = placePoint(hue, sat, lightness);
    if (placed) commit(placed.label);
    else tellReason(PICK_FULL);
    endPickIfBlocked();
  }

  // Add a selection point at the colour under a canvas point. sampleView leaves
  // this stage out: points select on the colour the stage receives, not on what
  // earlier points have made of it. Every outcome but a landed point is told.
  async function sampleColorAt(point) {
    if (picksWaiting === 0 && stuckNotice) { stuckNotice.close(); stuckNotice = null; }
    dropReason();
    picksWaiting++;
    const slow = later(PICK_SLOW_MS, showWaitingNotice);
    let giveUp;
    const gaveUp = new Promise((resolve) => { giveUp = later(PICK_GIVE_UP_MS, () => resolve(GAVE_UP)); });
    let rgb = null;
    try {
      rgb = await Promise.race([api.develop.sampleView(point, { [KCOUNT]: 0 }), gaveUp]);
    } catch (err) {
      console.warn("[color2d-editor] colour pick failed:", err);
    } finally {
      cancel(slow);
      cancel(giveUp);
      picksWaiting--;
      if (picksWaiting === 0) closeWaitingNotice();
    }
    if (rgb === GAVE_UP) {
      if (!stuckNotice) stuckNotice = tell(PICK_STUCK, "warning");
      return;
    }
    if (!rgb) {
      tellReason(PICK_UNREADABLE);
      return;
    }
    const [hh, ss, ll] = rgb2hsl(rgb[0], rgb[1], rgb[2]);
    if (ss < 0.04) {
      tellReason(PICK_NEUTRAL);
      return;
    }
    addPointAt(hh, ss, ll);
  }

  // While Pick is armed the extension holds the canvas's pick-drag tool: core
  // routes one plain click to it, takes turns with every other picker, pans on
  // Ctrl/Cmd/Space and lets go on Escape.
  const PICK_TOOL = { onPress: (point) => void sampleColorAt(point) };
  let pickHeld = false;
  _pickUnsub = ui.subscribe(() => {
    const { picking } = ui.get();
    if (picking === pickHeld) return;
    pickHeld = picking;
    api.develop.setPickDrag(picking ? PICK_TOOL : null);
  });

  // Ends the pick once core has let the tool go: Escape, or another
  // extension's picker.
  function PickerWatch() {
    const { picking } = usePicker();
    const held = api.develop.usePickDragHeld();
    React.useEffect(() => {
      if (picking && !held) ui.set({ picking: false });
    }, [picking, held]);
    return null;
  }

  // ---- panel ----

  // The slot placed by each of the wheel's last two presses (-1 for a press that
  // landed on a point). A double-click is two presses: it removes a point only if
  // the point was there before the first, so a double-click on empty wheel keeps
  // the point its first press put down instead of adding and removing it.
  const wheelPresses = { previous: -1, last: -1 };

  function ColorEditorPanel() {
    const t = api.i18n.useT();
    const paramBag = useDevelopStore((s) => s.paramBag);
    const { selected, picking, showing } = usePicker();
    useWhenFullSetting();
    const canvasRef = React.useRef(null);
    const wrapRef = React.useRef(null);
    const dragRef = React.useRef(null);
    // The wheel's widest size; it shrinks with a narrower panel. The canvas
    // backing store is SIZE × dpr for crispness.
    const SIZE = 188;
    const dpr = Math.min((typeof window !== "undefined" && window.devicePixelRatio) || 1, 3);
    const PIX = Math.round(SIZE * dpr);

    React.useEffect(() => {
      if (canvasRef.current) drawWheel(canvasRef.current, PIX, PIX / SIZE);
    }, [PIX]);

    const active = [];
    for (let i = 0; i < MAX_POINTS; i++) {
      if (isActive(paramBag, i)) active.push(i);
    }
    const sel = isActive(paramBag, selected) ? selected : (active.length ? active[0] : -1);

    // The wheel box's layout size: offsetWidth leaves out the interface-scale
    // zoom that getBoundingClientRect carries.
    const boxSize = () => wrapRef.current.offsetWidth || SIZE;

    // Reads the store, not this render's bag: the second press of a double-click
    // can land before the first press's point has rendered.
    const pointAt = (e) => {
      const bag = useDevelopStore.getState().paramBag;
      const points = [];
      for (let i = 0; i < MAX_POINTS; i++) if (isActive(bag, i)) points.push({ slot: i, a: readA(bag, i) });
      return hitWheelPoint(points, wrapRef.current.getBoundingClientRect(), boxSize(), e.clientX, e.clientY);
    };

    // Pointer -> (hueTurns, sat). getBoundingClientRect (not offsetX/Y) so it
    // survives Windows display scaling and the interface-scale zoom.
    const pointToHS = (clientX, clientY) => {
      const rect = wrapRef.current.getBoundingClientRect();
      const r0 = rect.width / 2;
      const dx = (clientX - rect.left - r0) / r0;
      const dy = (clientY - rect.top - r0) / r0;
      let ang = Math.atan2(dy, dx);
      if (ang < 0) ang += TWO_PI;
      return { hue: ang / TWO_PI, sat: Math.min(Math.hypot(dx, dy), 1) };
    };

    const onWheelDown = (e) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      wheelPresses.previous = wheelPresses.last;
      wheelPresses.last = -1;
      const hit = pointAt(e);
      if (hit !== -1) {
        ui.set({ selected: hit });
        dragRef.current = { slot: hit, label: null };
        return;
      }
      const { hue, sat } = pointToHS(e.clientX, e.clientY);
      const placed = placePoint(hue, sat, WHEEL_LIGHTNESS);
      if (!placed) return;
      wheelPresses.last = placed.slot;
      dragRef.current = placed;
      endPickIfBlocked();
    };

    const onWheelMove = (e) => {
      const drag = dragRef.current;
      if (drag == null) return;
      const { hue, sat } = pointToHS(e.clientX, e.clientY);
      const a = readA(useDevelopStore.getState().paramBag, drag.slot);
      writeSlots({ [KA(drag.slot)]: [hue, sat, a[2], a[3]] });
      if (!drag.label) drag.label = "Move colour point";
    };

    const onWheelUp = () => {
      const drag = dragRef.current;
      if (drag == null) return;
      dragRef.current = null;
      if (drag.label) commit(drag.label);
    };

    // Double-click a point to remove it (no Remove button — matches the canvas
    // "double-click to delete" convention).
    const onWheelDoubleClick = (e) => {
      const i = pointAt(e);
      if (i === -1 || i === wheelPresses.previous) return;
      dragRef.current = null;
      removePoint(i);
    };

    const a = sel >= 0 ? readA(paramBag, sel) : ZERO4;
    const b = sel >= 0 ? readB(paramBag, sel) : ZERO4;
    const c = sel >= 0 ? readC(paramBag, sel) : NO_BAND;
    const setA = (idx, val) => { const na = a.slice(); na[idx] = val; writeSlots({ [KA(sel)]: na }); };
    const setB = (idx, val) => { const nb = b.slice(); nb[idx] = val; writeSlots({ [KB(sel)]: nb }); };
    const lightRange = c[3] >= 0.5 ? Math.round(c[1] * 100) : 100;

    // Colour Grading's puck: a white ring around rgba(0,0,0,0.6) over white, an
    // even grey over every hue. The selected one adds a white halo outside a dark gap.
    const markers = active.map((i) => {
      const p = wheelMarkerPos(readA(paramBag, i), 100);
      const isSel = i === sel;
      return h("div", {
        key: i,
        style: {
          position: "absolute", left: p.x + "%", top: p.y + "%",
          width: "10px", height: "10px", marginLeft: "-5px", marginTop: "-5px",
          borderRadius: "50%", boxSizing: "border-box",
          background: "rgb(102, 102, 102)", border: "2px solid #fff",
          boxShadow: isSel ? "0 0 0 1.5px rgba(0,0,0,0.6), 0 0 0 3px #fff" : "none",
          pointerEvents: "none",
          zIndex: isSel ? 2 : 1,
        },
      });
    });

    const full = active.length >= MAX_POINTS;
    const blocked = pickBlocked(paramBag);
    const wheel = h("div", {
      key: "wheel",
      ref: wrapRef,
      title: !full
        ? t("Click to add a colour point, drag one to move it, double-click one to remove it")
        : blocked
          ? t("All {max} points are in use. Double-click one to remove it", { max: MAX_POINTS })
          : t("All {max} points are in use. Click to move the selected point there, double-click one to remove it", { max: MAX_POINTS }),
      onPointerDown: onWheelDown,
      onPointerMove: onWheelMove,
      onPointerUp: onWheelUp,
      onPointerCancel: onWheelUp,
      onDoubleClick: onWheelDoubleClick,
      style: {
        position: "relative", width: "100%", maxWidth: SIZE + "px", aspectRatio: "1 / 1",
        margin: "0 auto", borderRadius: "50%", cursor: api.cursors.resolve("crosshair"),
        touchAction: "none",
      },
    }, [
      h("canvas", { key: "cv", ref: canvasRef, width: PIX, height: PIX,
        style: { width: "100%", height: "100%", borderRadius: "50%", display: "block" } }),
      ...markers,
    ]);

    const pickerRow = h(Row, { key: "pick", gap: 4, justify: "center" }, [
      h(Button, {
        key: "pick",
        size: "sm",
        active: picking,
        "aria-pressed": picking,
        disabled: blocked && !picking,
        onClick: () => ui.set({ picking: !picking }),
        title: blocked
          ? t("All {max} points are in use. Double-click one on the wheel to remove it", { max: MAX_POINTS })
          : full
            ? t("Pick a colour from the image to move the selected point there (Esc or click again to stop)")
            : t("Pick a colour from the image to drop a selection point (Esc or click again to stop)"),
      }, h(PickerIcon, { size: 11 }), ` ${t("Pick from image")}`),
      h(Button, {
        key: "show",
        size: "sm",
        active: showing && sel >= 0,
        "aria-pressed": showing && sel >= 0,
        disabled: sel < 0,
        title: t("Show what the selected point selects, as white over black"),
        onClick: () => ui.set({ showing: !showing }),
      }, t("Show")),
      h(Button, {
        key: "delete",
        size: "sm",
        disabled: sel < 0,
        title: t("Delete the selected point"),
        onClick: () => removePoint(sel),
      }, t("Delete")),
    ]);

    const swatches = active.length ? h(ColourSwatches, {
      key: "points",
      ariaLabel: t("Colour points"),
      items: active.map((i) => {
        const pa = readA(paramBag, i);
        const [r, g, bl] = hslToRgb(pa[0], Math.min(pa[1], 1), readC(paramBag, i)[0]);
        return { id: String(i), label: t("Point {number}", { number: i + 1 }), colour: `rgb(${r}, ${g}, ${bl})` };
      }),
      value: String(sel),
      onChange: (id) => ui.set({ selected: Number(id) }),
    }) : null;

    // The selected point's colour, as the wheel and its lightness band read it.
    const colourField = sel >= 0 ? h(ColourField, {
      key: "colour",
      label: t("Colour"),
      hue: a[0] * 360,
      saturation: Math.min(a[1], 1) * 100,
      lightness: c[0] * 100,
      pick: { paramBag: { [KCOUNT]: 0 } },
      title: t("The colour the selected point selects; the eyedropper takes it from the photo"),
      onChange: ({ hue, saturation, lightness }) => {
        const bag = useDevelopStore.getState().paramBag;
        const pa = readA(bag, sel);
        const pc = readC(bag, sel);
        writeSlots(retarget(bag, sel,
          hue / 360,
          saturation === undefined ? pa[1] : saturation / 100,
          lightness === undefined ? pc[0] : lightness / 100));
      },
      onCommit: () => commit("Move colour point"),
    }) : null;

    const pointControls = sel >= 0 ? [
      h(Section, {
        key: "sel",
        title: t("Selection"),
        right: h("span", { title: t("Double-click a point on the wheel to remove it") },
          h(Badge, null, t("{index} of {count}", { index: active.indexOf(sel) + 1, count: active.length }))),
      }, h(Stack, { gap: 2 }, [
        h(Slider, { key: "range", label: t("Range"), value: Math.round((a[2] / 1.5) * 100),
          min: 5, max: 100, defaultValue: 40, onChange: (v) => setA(2, (v / 100) * 1.5), onCommit: () => commit("Colour point range") }),
        h(Slider, { key: "soft", label: t("Smoothness"), value: Math.round(a[3] * 100),
          min: 2, max: 100, defaultValue: 50, onChange: (v) => setA(3, v / 100), onCommit: () => commit("Colour point smoothness") }),
        h(Slider, { key: "light", label: t("Lightness range"), value: lightRange,
          min: 5, max: 100, defaultValue: 100, onChange: (v) => writeSlots({ [KC(sel)]: band(c[0], v / 100) }),
          onCommit: () => commit("Colour point lightness") }),
      ])),
      h(Section, { key: "adj", title: t("Adjust") }, h(Stack, { gap: 2 }, [
        h(Slider, { key: "hue", label: t("Hue"), value: Math.round(b[0] * 100),
          min: -100, max: 100, defaultValue: 0, onChange: (v) => setB(0, v / 100), onCommit: () => commit("Colour point hue") }),
        h(Slider, { key: "sat", label: t("Saturation"), value: Math.round(b[1] * 100),
          min: -100, max: 100, defaultValue: 0, onChange: (v) => setB(1, v / 100), onCommit: () => commit("Colour point saturation") }),
        h(Slider, { key: "lum", label: t("Luminance"), value: Math.round(b[2] * 100),
          min: -100, max: 100, defaultValue: 0, onChange: (v) => setB(2, v / 100), onCommit: () => commit("Colour point luminance") }),
      ])),
    ] : [];

    return h(Panel, { id: NAME, title: t(NAME) },
      h(Stack, { gap: 4 }, [pickerRow, swatches, wheel, colourField, ...pointControls].filter(Boolean)));
  }

  api.registerPanel({
    id: PANEL_ID,
    title: NAME,
    component: ColorEditorPanel,
    defaultDock: { module: "develop", direction: "right", order: 12, width: 280, height: 360 },
    onReset: clearAll,
  });

  api.registerSlot({
    id: SLOT_ID,
    slot: "develop-canvas-overlay",
    component: PickerWatch,
    order: 60,
  });
}

export function deactivate() {
  // Contributions are swept by the host on disable; just drop our own listeners.
  if (_retimer) { clearTimeout(_retimer); _retimer = null; }
  if (_settingsUnsub) { _settingsUnsub(); _settingsUnsub = null; }
  if (_pickUnsub) { _pickUnsub(); _pickUnsub = null; }
  for (const stop of _showUnsubs) stop();
  _showUnsubs = [];
  if (_dropShow) { _dropShow(); _dropShow = null; }
  for (const id of _pickTimers) clearTimeout(id);
  _pickTimers.clear();
}
