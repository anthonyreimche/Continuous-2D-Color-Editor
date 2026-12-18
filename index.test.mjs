// Tests for the Continuous 2D Colour Editor's colour wheel. Plain Node, no
// dependencies:
//
//   node --test        (npm test runs the same thing)
//
// The wheel is covered two ways: its pure geometry and drawing directly, and the
// real panel through a stand-in host API. The panel's hooks are inert there, so a
// render is a plain call and its pointer handlers are invoked with events shaped
// like the browser's.

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import {
  activate,
  deactivate,
  drawWheel,
  hitWheelPoint,
  rgb2hsl,
  wheelMarkerPos,
  wheelPointerPos,
} from "./index.js";

const SIZE = 188; // the wheel box's layout size, as the panel styles it
const ZOOMS = [1, 1.2, 0.8]; // Interface scale at 100%, 120% and 80%

const near = (actual, expected, eps, msg) =>
  assert.ok(Math.abs(actual - expected) <= eps, `${msg}: ${actual} is not within ${eps} of ${expected}`);

// The wheel box and a pointer over it as the browser reports them when Interface
// scale puts CSS `zoom` on <body>: client coordinates and getBoundingClientRect()
// are zoomed visual pixels, `zoom` times the layout pixels the markers sit in.
function underZoom(zoom, size = SIZE) {
  const rect = { left: 37 * zoom, top: 211 * zoom, width: size * zoom, height: size * zoom };
  const pointerAt = (p) => [rect.left + p.x * zoom, rect.top + p.y * zoom]; // p in layout px
  return { rect, pointerAt };
}

// Saved points as the panel reads them: A = (hueTurns, sat, range, soft).
const POINTS = [
  { slot: 0, a: [0.0, 0.9, 0.6, 0.5] },
  { slot: 3, a: [0.75, 0.5, 0.6, 0.5] },
  { slot: 6, a: [0.4, 0.8, 0.6, 0.5] },
];

// ---------------------------------------------------------------------------
// Hit-test geometry
// ---------------------------------------------------------------------------

test("wheelMarkerPos puts hue clockwise from the right, as Colour Grading's wheels do, and saturation along the radius", () => {
  const cases = [
    [[0, 1], { x: 188, y: 94 }],
    [[0.25, 1], { x: 94, y: 188 }],
    [[0.5, 0.5], { x: 47, y: 94 }],
    [[0.75, 1], { x: 94, y: 0 }],
    [[0.3, 0], { x: 94, y: 94 }],
  ];
  for (const [a, want] of cases) {
    const got = wheelMarkerPos(a, SIZE);
    near(got.x, want.x, 1e-9, `x of ${a}`);
    near(got.y, want.y, 1e-9, `y of ${a}`);
  }
});

test("wheelPointerPos divides the visual offset by the rendered/layout size ratio", () => {
  // A 188px box at zoom 1.2 reports 225.6px, so 120 visual px in is 100 layout px.
  const zoomed = wheelPointerPos({ left: 100, top: 50, width: 225.6, height: 225.6 }, SIZE, 220, 110);
  near(zoomed.x, 100, 1e-9, "x at 120%");
  near(zoomed.y, 50, 1e-9, "y at 120%");
  const plain = wheelPointerPos({ left: 100, top: 50, width: 188, height: 188 }, SIZE, 130, 90);
  near(plain.x, 30, 1e-9, "x at 100%");
  near(plain.y, 40, 1e-9, "y at 100%");
});

for (const zoom of ZOOMS) {
  test(`a point under the pointer is found at zoom ${zoom}`, () => {
    const { rect, pointerAt } = underZoom(zoom);
    for (const { slot, a } of POINTS) {
      const [x, y] = pointerAt(wheelMarkerPos(a, SIZE));
      assert.equal(hitWheelPoint(POINTS, rect, SIZE, x, y), slot, `slot ${slot}`);
    }
  });

  test(`the hit radius is 11 layout pixels at zoom ${zoom}`, () => {
    const { rect, pointerAt } = underZoom(zoom);
    const p = wheelMarkerPos(POINTS[1].a, SIZE);
    const along = (dx) => hitWheelPoint(POINTS, rect, SIZE, ...pointerAt({ x: p.x + dx, y: p.y }));
    assert.equal(along(10), 3, "10px right of the marker");
    assert.equal(along(-10), 3, "10px left of the marker");
    assert.equal(along(12), -1, "12px right of the marker");
    assert.equal(along(-12), -1, "12px left of the marker");
  });

  test(`a pointer away from every point is a miss at zoom ${zoom}`, () => {
    const { rect, pointerAt } = underZoom(zoom);
    for (const spot of [{ x: 94, y: 94 }, { x: 60, y: 160 }, { x: 150, y: 150 }, { x: 10, y: 10 }]) {
      assert.equal(hitWheelPoint(POINTS, rect, SIZE, ...pointerAt(spot)), -1, `${spot.x},${spot.y}`);
    }
    assert.equal(hitWheelPoint([], rect, SIZE, ...pointerAt({ x: 94, y: 94 })), -1, "no points");
  });

  if (zoom !== 1) {
    test(`a point's unscaled hit zone is a miss at zoom ${zoom}`, () => {
      // Reading a layout position as a visual offset puts it at layout position
      // p / zoom: the spot the unscaled comparison used to accept.
      const { rect, pointerAt } = underZoom(zoom);
      for (const { slot, a } of POINTS) {
        const p = wheelMarkerPos(a, SIZE);
        const [x, y] = pointerAt({ x: p.x / zoom, y: p.y / zoom });
        assert.equal(hitWheelPoint(POINTS, rect, SIZE, x, y), -1, `slot ${slot}`);
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Wheel colours
// ---------------------------------------------------------------------------

// Draw the wheel the way the panel does, into a fake canvas, and read pixels back.
function drawnWheel(size) {
  let image = null;
  const ctx = {
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (img) => { image = img; },
    beginPath() {},
    arc() {},
    stroke() {},
  };
  drawWheel({ getContext: () => ctx }, size);
  return (x, y) => {
    const i = (Math.floor(y) * size + Math.floor(x)) * 4;
    return [...image.data.slice(i, i + 4)];
  };
}

test("the colour drawn under a point is the colour that point selects", () => {
  const pixel = drawnWheel(SIZE);
  for (const hue of [0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.85]) {
    for (const sat of [0.3, 0.5, 0.7, 0.9]) {
      const at = wheelMarkerPos([hue, sat], SIZE);
      const [r, g, b] = pixel(at.x, at.y);
      const [h, s, l] = rgb2hsl(r / 255, g / 255, b / 255);
      const read = [h, s, l].map((v) => v.toFixed(3)).join(", ");
      const label = `hue ${hue}, sat ${sat}: drawn colour reads as HSL(${read})`;
      near(s, sat, 0.03, label);
      near(l, 0.5, 0.03, label);
      const dh = Math.abs(h - hue);
      near(Math.min(dh, 1 - dh), 0, 0.02, label);
    }
  }
});

// ---------------------------------------------------------------------------
// The real panel, driven through a stand-in host API
// ---------------------------------------------------------------------------

// The saved format: one pair of vec4s per slot in the develop param bag.
const KA = (i) => `color2d-editor.color.uCP${i}A`;
const KB = (i) => `color2d-editor.color.uCP${i}B`;
const KC = (i) => `color2d-editor.color.uCP${i}C`;
const KSHOW = "color2d-editor.color.uCPShow";

function* walk(node) {
  yield node;
  if (Array.isArray(node)) for (const n of node) yield* walk(n);
  else if (node && typeof node === "object") {
    if (node.props?.right !== undefined) yield* walk(node.props.right);
    yield* walk(node.children);
  }
}
const isElement = (n) => n !== null && typeof n === "object" && !Array.isArray(n);

const TOKENS = {
  accent: "T-accent", border: "T-border", borderSubtle: "T-subtle", textMuted: "T-muted",
  textSecondary: "T-secondary", white: "T-white",
};

// The pick stand-in's frame: the orange patch as the photo has it, and as it
// shows once a point has moved it to yellow.
const UNEDITED = [224, 124, 47];
const EDITED = [224, 212, 47];
const KCOUNT = "color2d-editor.color.uCPCount";
const AUTO_DISMISS_MS = 6000; // core's notification-store

// Fills `{name}` placeholders the way core does.
const fill = (text, values) =>
  text.replace(/\{(\w+)\}/g, (token, name) => (values?.[name] === undefined ? token : String(values[name])));

// Activate the extension against the stand-in API. `saved` lists [hueTurns, sat]
// points already in the photo's param bag; `prefs` are the Preferences values;
// `messages` is the language in use's locale file, English when empty.
function openEditor(saved = [], prefs = {}, { language = "en", messages = {} } = {}) {
  // Every key the extension asked api.i18n for.
  const asked = new Set();
  const t = (key, values) => {
    asked.add(key);
    return fill(messages[key] ?? key, values);
  };
  const bag = {};
  saved.forEach(([hue, sat], i) => {
    bag[KA(i)] = [hue, sat, 0.6, 0.5];
    bag[KB(i)] = [0, 0, 0, 1];
  });
  bag[KCOUNT] = saved.length;
  const writes = [];
  const commits = [];
  const state = {
    paramBag: bag,
    params: { exposure: 0 },
    previewParams: null,
    setDynParams: (patch) => { writes.push(patch); Object.assign(bag, patch); },
    commitEdit: async (label) => { commits.push(label); },
  };
  const registered = {};
  const pickDrags = [];
  const samples = [];
  const notices = [];
  // What sampleView answers: by default the patch's colour with the caller's
  // bag merged over the photo's; a test can hand back its own promise.
  let sampler = (point, paramBag) => {
    const merged = { ...bag, ...(paramBag ?? {}) };
    return Promise.resolve((merged[KCOUNT] > 0 ? EDITED : UNEDITED).map((v) => v / 255));
  };
  const effects = [];
  const settingListeners = new Set();
  let rerenders = 0;
  let pickDragHeld = false;
  const viewValues = [];
  const storeListeners = new Set();
  activate({
    react: {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useRef: (current) => ({ current }),
      useState: (value) => [value, () => { rerenders++; }],
      useEffect: (effect) => { effects.push(effect); },
    },
    develop: {
      setPickDrag: (tool) => { pickDrags.push(tool); },
      setViewValues: (values) => { viewValues.push(values); },
      usePickDragHeld: () => pickDragHeld,
      sampleView: (point, paramBag) => {
        samples.push({ point, paramBag });
        return sampler(point, paramBag);
      },
      captureFrame: () => { throw new Error("the picker samples through sampleView"); },
    },
    components: { Panel: "Panel", Slider: "Slider", PickerIcon: "PickerIcon" },
    // Core has notify under ui only (3.2.8 and 3.2.9); there is no top-level api.notify.
    ui: {
      Button: "Button", Section: "Section", Stack: "Stack", Row: "Row", Badge: "Badge", tokens: TOKENS,
      ColourField: "ColourField", ColourSwatches: "ColourSwatches",
      // As core's notification store does on 3.2.8 and 3.2.9: an info or success
      // notice with no progress or action goes AUTO_DISMISS_MS after it was shown
      // or last updated, and updating one that has gone does nothing.
      notify: (notice) => {
        const shown = { tone: "info", ...(typeof notice === "string" ? { message: notice } : notice), open: true };
        notices.push(shown);
        let timer = null;
        const schedule = () => {
          clearTimeout(timer);
          const passes = shown.progress == null && shown.action == null && (shown.tone === "info" || shown.tone === "success");
          if (!passes) return;
          timer = setTimeout(() => { shown.open = false; }, AUTO_DISMISS_MS);
          timer?.unref?.();
        };
        schedule();
        return {
          update: (next) => {
            if (!shown.open) return;
            Object.assign(shown, next);
            schedule();
          },
          close: () => { clearTimeout(timer); shown.open = false; },
        };
      },
    },
    i18n: { t, useT: () => t, language: () => language, useLanguage: () => language, onChange: () => () => {} },
    cursors: { labels: {}, resolve: (token) => `cursor:${token}` },
    stores: {
      useDevelopStore: Object.assign((select) => select(state), {
        getState: () => state,
        subscribe: (listener) => { storeListeners.add(listener); return () => storeListeners.delete(listener); },
      }),
    },
    settings: {
      get: (key, fallback) => (key in prefs ? prefs[key] : fallback),
      set: (key, value) => {
        prefs[key] = value;
        for (const listener of [...settingListeners]) listener(key, value);
      },
      onChange: (listener) => { settingListeners.add(listener); return () => settingListeners.delete(listener); },
    },
    registerProcessingStage: (stage) => { registered.stage = stage; },
    registerSettings: (settings) => { registered.settings = settings; },
    registerPanel: (panel) => { registered.panel = panel; },
    registerSlot: (slot) => { registered.slot = slot; },
  });

  // Render the panel once with the wheel box `size` layout pixels wide, placed
  // under `zoom`.
  function render(zoom, size = SIZE) {
    const tree = registered.panel.component();
    const wheel = [...walk(tree)].filter(isElement).find((n) => n.props.onDoubleClick);
    const { rect, pointerAt } = underZoom(zoom, size);
    wheel.props.ref.current = { getBoundingClientRect: () => rect, offsetWidth: size };
    const pointer = (clientX, clientY, extra = {}) => ({
      button: 0, pointerId: 1, clientX, clientY,
      preventDefault() {}, currentTarget: { setPointerCapture() {} }, ...extra,
    });
    return {
      size,
      wheel,
      pointerAt,
      // Layout position of each drawn marker, in slot order. Markers sit at a
      // percentage of the box, so the wheel can shrink with the panel.
      markers: [...walk(wheel.children)]
        .filter((n) => isElement(n) && n.type === "div")
        .map((m) => ({
          x: (parseFloat(m.props.style.left) / 100) * size,
          y: (parseFloat(m.props.style.top) / 100) * size,
          style: m.props.style,
        })),
      texts: [...walk(tree)].filter((n) => typeof n === "string"),
      press: ([clientX, clientY]) => wheel.props.onPointerDown(pointer(clientX, clientY)),
      move: ([clientX, clientY]) => wheel.props.onPointerMove(pointer(clientX, clientY)),
      release: ([clientX, clientY]) => wheel.props.onPointerUp(pointer(clientX, clientY)),
      doubleClick: ([clientX, clientY]) => wheel.props.onDoubleClick({ clientX, clientY }),
    };
  }

  // The slot's component, rendered once: the effects it asks for, run.
  function renderWatch() {
    effects.length = 0;
    registered.slot.component();
    for (const effect of effects.splice(0)) effect();
  }

  // The panel mounted: rendered once with its effects run, as React would.
  function mountPanel() {
    effects.length = 0;
    registered.panel.component();
    const cleanups = effects.splice(0).map((effect) => effect());
    return () => cleanups.forEach((cleanup) => typeof cleanup === "function" && cleanup());
  }

  const pickButton = () =>
    [...walk(registered.panel.component())].filter(isElement).find((n) => n.type === "Button");

  // The Pick button, pressed.
  const pressPick = () => pickButton().props.onClick();

  // A click on the photo while Pick is armed, through the held pick-drag tool,
  // once its sample has landed. setImmediate, so mocked timers don't hold it.
  async function pickOnImage(point = { x: 1, y: 1 }) {
    pickDrags.at(-1).onPress(point);
    await settle();
  }

  return {
    bag, writes, commits, samples, notices, registered, render, pickDrags, pressPick, pickButton, pickOnImage,
    renderWatch, mountPanel, prefs, asked, viewValues,
    // Another photo opened: its own bag, as the develop store swaps it in.
    openPhoto: (next) => {
      for (const key of Object.keys(bag)) delete bag[key];
      Object.assign(bag, next);
      for (const listener of [...storeListeners]) listener(state, state);
    },
    rerenders: () => rerenders,
    setPref: (key, value) => {
      prefs[key] = value;
      for (const listener of [...settingListeners]) listener(key, value);
    },
    holdPickDrag: (held) => { pickDragHeld = held; },
    sampleWith: (next) => { sampler = next; },
    close: () => deactivate(),
  };
}

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
}

const SAVED = [[0.0, 0.9], [0.75, 0.5], [0.4, 0.8]];

for (const zoom of ZOOMS) {
  test(`pressing a point selects it and adds no second one at zoom ${zoom}`, () => {
    const editor = openEditor(SAVED);
    const view = editor.render(zoom);
    assert.equal(view.markers.length, 3);
    view.press(view.pointerAt(view.markers[1]));
    assert.equal(editor.writes.length, 0, "a press on a marker must not add a point");
    assert.ok(editor.render(zoom).texts.includes("2 of 3"), "the pressed point is selected");
    editor.close();
  });

  test(`double-clicking a point removes it at zoom ${zoom}`, () => {
    const editor = openEditor(SAVED);
    const view = editor.render(zoom);
    view.doubleClick(view.pointerAt(view.markers[1]));
    assert.deepEqual(editor.bag[KB(1)], [0, 0, 0, 0], "the double-clicked point is cleared");
    assert.deepEqual(editor.bag[KB(0)], [0, 0, 0, 1], "the first point stays");
    assert.deepEqual(editor.bag[KB(2)], [0, 0, 0, 1], "the last point stays");
    assert.equal(editor.commits.length, 1, "one undo step");
    editor.close();
  });

  test(`double-clicking away from every point removes nothing at zoom ${zoom}`, () => {
    const editor = openEditor(SAVED);
    const view = editor.render(zoom);
    const spots = [{ x: 94, y: 94 }];
    // Where the unscaled comparison used to find a point.
    if (zoom !== 1) spots.push(...view.markers.map((m) => ({ x: m.x / zoom, y: m.y / zoom })));
    for (const spot of spots) view.doubleClick(view.pointerAt(spot));
    assert.equal(editor.writes.length, 0, "nothing written");
    assert.equal(editor.commits.length, 0, "nothing committed");
    editor.close();
  });

  test(`pressing empty wheel drops a point under the pointer at zoom ${zoom}`, () => {
    const editor = openEditor([[0.0, 0.9]]);
    const view = editor.render(zoom);
    const spot = { x: 60, y: 160 }; // layout px, clear of the one marker
    view.press(view.pointerAt(spot));
    assert.equal(editor.writes.length, 1, "one new point");
    const placed = wheelMarkerPos(editor.bag[KA(1)], view.size);
    near(placed.x, spot.x, 1e-6, "marker x");
    near(placed.y, spot.y, 1e-6, "marker y");
    editor.close();
  });
}

test("activate registers the stage, settings, panel and picker watch slot the app expects", () => {
  const editor = openEditor();
  const { stage, settings, panel, slot } = editor.registered;
  assert.equal(stage.id, "color2d-editor.color");
  assert.equal(stage.phase, "display-adjust");
  const keys = Array.from({ length: 8 }, (_, i) => [`uCP${i}A`, `uCP${i}B`, `uCP${i}C`]).flat().concat("uCPCount", "uCPShow");
  assert.deepEqual(stage.uniforms.map((u) => u.key), keys);
  assert.ok(Array.isArray(settings.fields));
  assert.equal(panel.id, "color2d-editor.panel");
  assert.equal(slot.slot, "develop-canvas-overlay");
  assert.equal(typeof deactivate, "function");
  editor.close();
});

// On process version 2 the host clips a display stage that declares no space to
// [0, 1] ahead of its block, outside its own gate, for as long as it is
// registered: every photo, points or not. The stage declares the display's own
// space and clips only the colours a point actually moves.
test("the stage declares the display's own space, so the host adds no clip outside the gate", () => {
  const editor = openEditor();
  assert.deepEqual(editor.registered.stage.space, { encoding: "perceptual" });
  editor.close();
});

test("colours no point moves pass through before any clip", () => {
  const editor = openEditor();
  const { helpers } = editor.registered.stage;
  const apply = helpers.slice(helpers.indexOf("vec3 c2d_apply(vec3 col)"));
  const noPoints = apply.indexOf("if (uCPCount < 1) return col;");
  const firstClip = apply.indexOf("clamp(col, 0.0, 1.0)");
  const untouched = apply.indexOf("if (chromaW < 1e-4 || acc == vec3(0.0)) return col;");
  const roundTrip = apply.indexOf("c2d_hsl2rgb(hsl)");
  assert.ok(noPoints > 0 && noPoints < firstClip, "no points: pass through before clipping");
  assert.ok(untouched > apply.indexOf("c2d_pt(7.0, uCP7A, uCP7B, uCP7C, hsl, pPix, acc, shown);"), "the zero-weight guard follows the point loop");
  assert.ok(untouched > 0 && untouched < roundTrip, "zero weight: pass through before the HSL round trip");
  editor.close();
});

// ---------------------------------------------------------------------------
// The on-image eyedropper: core's pick-drag tool
// ---------------------------------------------------------------------------

test("Pick holds the canvas's pick-drag tool and lets it go when pressed again", () => {
  const editor = openEditor();
  editor.pressPick();
  editor.pressPick();
  assert.equal(editor.pickDrags.length, 2);
  assert.equal(typeof editor.pickDrags[0].onPress, "function");
  assert.equal(editor.pickDrags[1], null);
  editor.close();
});

test("the picker ends when core lets the pick-drag tool go, and not while it holds it", () => {
  const editor = openEditor();
  editor.pressPick();
  editor.holdPickDrag(true);
  editor.renderWatch();
  assert.equal(editor.pickDrags.length, 1);
  editor.holdPickDrag(false);
  editor.renderWatch();
  assert.equal(editor.pickDrags.at(-1), null);
  editor.close();
});

test("the picker keeps no key listeners of its own", () => {
  const listened = [];
  const real = globalThis.window;
  globalThis.window = { addEventListener: (type) => listened.push(type) };
  try {
    const editor = openEditor();
    editor.pressPick();
    editor.holdPickDrag(true);
    editor.renderWatch();
    editor.close();
  } finally {
    globalThis.window = real;
  }
  assert.deepEqual(listened, []);
});

test("Pick is the ui kit's Button over core's eyedropper, not a hand-drawn one", () => {
  const editor = openEditor();
  const tree = [...walk(editor.registered.panel.component())].filter(isElement);
  const pick = tree.find((n) => n.type === "Button");
  assert.equal(pick.props.active, false);
  assert.ok([...walk(pick.children)].some((n) => isElement(n) && n.type === "PickerIcon"));
  assert.deepEqual(tree.filter((n) => n.type === "svg" || n.type === "button"), []);
  editor.pressPick();
  editor.close();
});

test("the panel takes its colours from the ui tokens and keeps no hint line", () => {
  const editor = openEditor(SAVED);
  const tree = [...walk(editor.registered.panel.component())].filter(isElement);
  assert.deepEqual(tree.filter((n) => JSON.stringify(n.props.style ?? {}).includes("var(--")), []);
  assert.ok(![...walk(tree)].includes("Double-click to remove"));
  assert.ok(tree.some((n) => /Double-click/.test(n.props.title ?? "")));
  editor.close();
});

// ---------------------------------------------------------------------------
// Panel layout: the kit's Section, Stack and Row, tooltips instead of captions
// ---------------------------------------------------------------------------

const panelTree = (editor) => [...walk(editor.registered.panel.component())].filter(isElement);
const wheelOf = (tree) => tree.find((n) => n.props.onDoubleClick);

test("the stage sleeps while no point is active", () => {
  const editor = openEditor();
  assert.deepEqual(editor.registered.stage.dormantWhen, { uCPCount: 0 });
  editor.close();
});

test("an empty wheel shows no help paragraph and explains itself in its tooltip", () => {
  const editor = openEditor();
  const tree = panelTree(editor);
  const texts = [...walk(editor.registered.panel.component())].filter((n) => typeof n === "string");
  assert.ok(!texts.some((t) => /Click the wheel/.test(t)), "no help paragraph");
  assert.equal(wheelOf(tree).props.title,
    "Click to add a colour point, drag one to move it, double-click one to remove it");
  editor.close();
});

test("a full wheel says so in its tooltip", () => {
  const editor = openEditor(Array.from({ length: 8 }, (_, i) => [i / 8, 0.7]));
  assert.equal(wheelOf(panelTree(editor)).props.title,
    "All 8 points are in use. Double-click one to remove it");
  editor.close();
});

test("the panel shows no point-count caption", () => {
  const editor = openEditor(SAVED);
  const texts = [...walk(editor.registered.panel.component())].filter((n) => typeof n === "string");
  assert.ok(!texts.some((t) => /points$/.test(t)));
  editor.close();
});

test("the selected point's sliders sit in kit Sections over Stack gap 2, under an outer Stack gap 4", () => {
  const editor = openEditor(SAVED);
  const panel = editor.registered.panel.component();
  const outer = panel.children[0];
  assert.equal(outer.type, "Stack");
  assert.equal(outer.props.gap, 4);
  const tree = panelTree(editor);
  const sections = tree.filter((n) => n.type === "Section");
  assert.deepEqual(sections.map((n) => n.props.title), ["Selection", "Adjust"]);
  const sliderKeys = sections.map((sec) => {
    const [stack] = sec.children;
    assert.equal(stack.type, "Stack");
    assert.equal(stack.props.gap, 2);
    return [...walk(stack.children)].filter((n) => isElement(n) && n.type === "Slider").map((n) => n.key ?? n.props.key);
  });
  assert.deepEqual(sliderKeys, [["range", "soft", "light"], ["hue", "sat", "lum"]]);
  const right = sections[0].props.right;
  assert.match(right.props.title, /Double-click/);
  assert.ok([...walk(right)].some((n) => isElement(n) && n.type === "Badge"));
  assert.ok(tree.some((n) => n.type === "Row" && [...walk(n.children)].some((c) => isElement(c) && c.type === "Button")));
  editor.close();
});

test("an empty wheel shows no Sections", () => {
  const editor = openEditor();
  assert.deepEqual(panelTree(editor).filter((n) => n.type === "Section"), []);
  editor.close();
});

test("the panel sets no inline type", () => {
  const editor = openEditor(SAVED);
  const tree = panelTree(editor);
  assert.deepEqual(tree.filter((n) => n.props.style?.fontSize !== undefined || n.props.style?.fontFamily !== undefined), []);
  editor.close();
});

test("the wheel takes core's crosshair cursor token", () => {
  const editor = openEditor(SAVED);
  assert.equal(wheelOf(panelTree(editor)).props.style.cursor, "cursor:crosshair");
  editor.close();
});

// ---------------------------------------------------------------------------
// Real-app findings, 2026-11-30
// ---------------------------------------------------------------------------

const MANIFEST = JSON.parse(readFileSync(new URL("./safelight.json", import.meta.url), "utf8"));
const hueOf = (rgb) => rgb2hsl(...rgb.map((v) => v / 255))[0];
const activeSlots = (bag) => Array.from({ length: 8 }, (_, i) => i).filter((i) => (bag[KB(i)] ?? [0, 0, 0, 0])[3] >= 0.5);
const sliderOf = (editor, key) => panelTree(editor).find((n) => n.type === "Slider" && n.props.key === key);

test("Pick from image samples the photo without this extension's own points", async () => {
  // Point A has moved the orange patch to yellow; picking the patch again must
  // land on its own orange, the colour the stage selects on.
  const editor = openEditor([[hueOf(UNEDITED), 0.75]]);
  editor.bag[KB(0)] = [1, 0, 0, 1];
  editor.pressPick();
  await editor.pickOnImage({ x: 12, y: 34 });
  assert.equal(editor.samples.length, 1, "core's sampleView reads the pick");
  assert.deepEqual(editor.samples[0].point, { x: 12, y: 34 });
  assert.equal(editor.samples[0].paramBag?.[KCOUNT], 0, "the sample leaves this stage out");
  assert.deepEqual(activeSlots(editor.bag), [0, 1]);
  near(editor.bag[KA(1)][0], hueOf(UNEDITED), 1e-6, "the new point's hue");
  editor.close();
});

test("Luminance strength stops at 100, so Luminance -100 never drives the gain below zero", () => {
  const field = (editor) => editor.registered.settings.fields.find((f) => f.key === "lumStrength");
  const gainOf = (editor) => {
    const m = editor.registered.stage.helpers.match(/rgb \*= max\(1\.0 \+ lumAdj \* ([\d.]+), 0\.0\)/);
    assert.ok(m, "the luminance gain is floored at zero");
    return parseFloat(m[1]);
  };
  const plain = openEditor();
  assert.ok(field(plain).max <= 100, `max ${field(plain).max}`);
  near(gainOf(plain), 0.6, 1e-9, "default gain");
  plain.close();
  const saved = openEditor([], { lumStrength: 150 }); // saved before the cap
  assert.ok(1 - gainOf(saved) >= 0, `gain ${gainOf(saved)} turns -100 negative`);
  saved.close();
});

test("a full wheel adds nothing by default, from the wheel or from the image", async () => {
  const editor = openEditor(Array.from({ length: 8 }, (_, i) => [i / 8, 0.7]));
  const view = editor.render(1);
  view.press(view.pointerAt(view.markers[7]));
  view.release(view.pointerAt(view.markers[7]));
  const before = JSON.stringify(editor.bag);
  view.press(view.pointerAt({ x: 94, y: 94 }));
  view.release(view.pointerAt({ x: 94, y: 94 }));
  const pick = editor.pickButton();
  assert.equal(pick.props.disabled, true, "Pick is off while every point is used");
  assert.match(pick.props.title, /All 8 points are in use/);
  editor.pressPick();
  if (editor.pickDrags.at(-1)) await editor.pickOnImage();
  assert.equal(JSON.stringify(editor.bag), before, "nothing moved");
  assert.deepEqual(editor.commits, [], "no undo step");
  editor.close();
});

test("the full-wheel preference moves the selected point, from the wheel and from the image alike", async () => {
  const editor = openEditor(Array.from({ length: 8 }, (_, i) => [i / 8, 0.7]), { whenFull: "retarget" });
  const field = editor.registered.settings.fields.find((f) => f.key === "whenFull");
  assert.equal(field.type, "select");
  assert.equal(field.default, "ignore");
  const view = editor.render(1);
  view.press(view.pointerAt(view.markers[7]));
  view.release(view.pointerAt(view.markers[7]));
  const spot = { x: 60, y: 160 };
  view.press(view.pointerAt(spot));
  view.release(view.pointerAt(spot));
  const placed = wheelMarkerPos(editor.bag[KA(7)], SIZE);
  near(placed.x, spot.x, 1e-6, "wheel: marker x");
  near(placed.y, spot.y, 1e-6, "wheel: marker y");
  assert.equal(activeSlots(editor.bag).length, 8);
  assert.equal(editor.commits.length, 1, "one step for the wheel move");
  assert.notEqual(editor.pickButton().props.disabled, true);
  editor.pressPick();
  await editor.pickOnImage();
  near(editor.bag[KA(7)][0], hueOf(UNEDITED), 1e-6, "image: the selected point takes the picked hue");
  assert.equal(editor.commits.length, 2, "one step for the pick");
  editor.close();
});

test("picking the last free point ends the pick when the wheel then adds nothing", async () => {
  const editor = openEditor(Array.from({ length: 7 }, (_, i) => [i / 8, 0.7]));
  editor.pressPick();
  await editor.pickOnImage();
  assert.equal(activeSlots(editor.bag).length, 8);
  assert.equal(editor.pickDrags.at(-1), null, "the pick-drag tool is let go");
  editor.close();
});

for (const zoom of ZOOMS) {
  test(`double-clicking empty wheel leaves one new point and one undo step at zoom ${zoom}`, () => {
    const editor = openEditor([[0.0, 0.9]]);
    const view = editor.render(zoom);
    const at = view.pointerAt({ x: 60, y: 160 });
    view.press(at); view.release(at);
    view.press(at); view.release(at);
    view.doubleClick(at);
    assert.deepEqual(activeSlots(editor.bag), [0, 1], "the new point stays");
    assert.equal(editor.commits.length, 1, "only the add is a step");
    editor.close();
  });
}

test("pressing a point and letting go without moving it makes no undo step", () => {
  const editor = openEditor(SAVED);
  const view = editor.render(1);
  const at = view.pointerAt(view.markers[1]);
  view.press(at); view.release(at);
  assert.deepEqual(editor.commits, []);
  editor.close();
});

test("the wheel shrinks with a narrow panel instead of overflowing it", () => {
  const editor = openEditor(SAVED);
  const { style } = editor.render(1).wheel.props;
  assert.equal(style.width, "100%");
  assert.equal(style.maxWidth, `${SIZE}px`);
  assert.equal(style.aspectRatio, "1 / 1");
  for (const zoom of ZOOMS) {
    const view = editor.render(zoom, 150);
    for (const [i, m] of view.markers.entries()) {
      const want = wheelMarkerPos([SAVED[i][0], SAVED[i][1]], 150);
      near(m.x, want.x, 1e-6, `marker ${i} x at 150px`);
      near(m.y, want.y, 1e-6, `marker ${i} y at 150px`);
    }
    view.press(view.pointerAt(view.markers[2]));
    assert.ok(editor.render(zoom, 150).texts.includes("3 of 3"), `the pressed point is selected at zoom ${zoom}`);
  }
  editor.close();
});

test("a 150px wheel drops a point under the pointer", () => {
  const editor = openEditor([[0.0, 0.9]]);
  const view = editor.render(1.2, 150);
  const spot = { x: 40, y: 120 };
  view.press(view.pointerAt(spot));
  const placed = wheelMarkerPos(editor.bag[KA(1)], 150);
  near(placed.x, spot.x, 1e-6, "marker x");
  near(placed.y, spot.y, 1e-6, "marker y");
  editor.close();
});

test("points are Colour Grading's puck: a white ring around an even grey centre", () => {
  // Colour Grading fills rgba(0,0,0,0.6) over an opaque white disc, so the
  // centre is the same grey over every hue.
  const editor = openEditor(SAVED);
  const view = editor.render(1);
  for (const { style } of view.markers) {
    assert.equal(style.width, "10px");
    assert.equal(style.height, "10px");
    assert.equal(style.border, "2px solid #fff");
    assert.equal(style.background, "rgb(102, 102, 102)");
  }
  editor.close();
});

test("the wheel has Colour Grading's rgba(0,0,0,0.4) rim stroke, one layout pixel wide", () => {
  for (const dpr of [1, 2]) {
    const strokes = [];
    let arc = null;
    const ctx = {
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
      beginPath() {},
      arc: (...args) => { arc = args; },
      stroke() { strokes.push({ style: this.strokeStyle, width: this.lineWidth, arc }); },
    };
    const size = 40 * dpr;
    drawWheel({ getContext: () => ctx }, size, dpr);
    assert.equal(strokes.length, 1, `one rim stroke at dpr ${dpr}`);
    assert.equal(strokes[0].style, "rgba(0,0,0,0.4)");
    assert.equal(strokes[0].width, dpr);
    const [cx, cy, r] = strokes[0].arc;
    assert.equal(cx, size / 2);
    assert.equal(cy, size / 2);
    near(r + dpr / 2, size / 2, 1e-9, `the stroke sits inside the rim at dpr ${dpr}`);
  }
});

test("the wheel's rim is drawn on the wheel, not an inset ring hidden under the canvas", () => {
  const editor = openEditor(SAVED);
  assert.equal(editor.render(1).wheel.props.style.boxShadow, undefined);
  editor.close();
});

test("yellow sits lower right and blue upper left, as on Colour Grading's wheels", () => {
  const yellow = wheelMarkerPos([1 / 6, 1], SIZE);
  const blue = wheelMarkerPos([2 / 3, 1], SIZE);
  assert.ok(yellow.x > 94 && yellow.y > 94, "yellow lower right");
  assert.ok(blue.x < 94 && blue.y < 94, "blue upper left");
});

test("the extension goes by its manifest name everywhere", () => {
  const name = MANIFEST.name;
  const editor = openEditor(SAVED);
  const { panel, settings, stage } = editor.registered;
  assert.equal(panel.title, name);
  assert.equal(panel.component().props.title, name);
  // Core titles a section with no title by the extension's id, not its name.
  assert.equal(settings.title, name);
  assert.equal(stage.name, name);
  editor.close();
});

test("each history step names what changed", () => {
  const name = MANIFEST.name;
  const editor = openEditor([[0.0, 0.9]]);
  const view = editor.render(1);
  const empty = view.pointerAt({ x: 60, y: 160 });
  view.press(empty); view.release(empty);
  const placed = view.pointerAt(wheelMarkerPos(editor.bag[KA(1)], SIZE));
  view.press(placed); view.move(view.pointerAt({ x: 70, y: 150 })); view.release(placed);
  for (const key of ["range", "soft", "light", "hue", "sat", "lum"]) sliderOf(editor, key).props.onCommit();
  const moved = view.pointerAt(wheelMarkerPos(editor.bag[KA(1)], SIZE));
  view.press(moved); view.release(moved);
  view.press(moved); view.release(moved);
  view.doubleClick(moved);
  // The History rail truncates a step past about 30 characters, so the action
  // leads and the tool is named in each step's tooltip.
  assert.deepEqual(editor.commits, [
    "Add colour point",
    "Move colour point",
    "Colour point range",
    "Colour point smoothness",
    "Colour point lightness",
    "Colour point hue",
    "Colour point saturation",
    "Colour point luminance",
    "Remove colour point",
  ]);
  editor.registered.panel.onReset();
  assert.equal(editor.commits.at(-1), "Reset colour points");
  for (const label of editor.commits) assert.ok(label.length <= 24, `${label} fits the History rail`);
  editor.close();
});

test("the stage's values have names for History's step tooltips", () => {
  const editor = openEditor();
  const labels = Object.fromEntries(editor.registered.stage.uniforms.map((u) => [u.key, u.label]));
  assert.equal(labels.uCP0A, "Point 1 selection");
  assert.equal(labels.uCP0B, "Point 1 adjustment");
  assert.equal(labels.uCP7A, "Point 8 selection");
  assert.equal(labels.uCP7B, "Point 8 adjustment");
  assert.equal(labels.uCP0C, "Point 1 lightness");
  assert.equal(labels.uCP7C, "Point 8 lightness");
  assert.equal(labels.uCPShow, "Show");
  assert.equal(labels.uCPCount, "Points");
  editor.close();
});

test("Reset on a never-edited photo writes nothing and adds no step", () => {
  const editor = openEditor();
  delete editor.bag[KCOUNT];
  editor.registered.panel.onReset();
  assert.deepEqual(editor.writes, []);
  assert.deepEqual(editor.commits, []);
  editor.close();
});

test("Reset clears the saved points and only the keys the photo holds", () => {
  const editor = openEditor(SAVED);
  editor.registered.panel.onReset();
  assert.equal(editor.writes.length, 1);
  const written = Object.keys(editor.writes[0]).sort();
  assert.deepEqual(written, [KA(0), KA(1), KA(2), KB(0), KB(1), KB(2), KCOUNT].sort());
  assert.deepEqual(activeSlots(editor.bag), []);
  assert.equal(editor.bag[KCOUNT], 0);
  assert.deepEqual(editor.commits, ["Reset colour points"]);
  editor.close();
});

test("changing 'When all points are used' re-renders the panel", () => {
  const editor = openEditor(Array.from({ length: 8 }, (_, i) => [i / 8, 0.7]));
  const unmount = editor.mountPanel();
  assert.equal(editor.pickButton().props.disabled, true);
  const before = editor.rerenders();
  editor.setPref("whenFull", "retarget");
  assert.ok(editor.rerenders() > before, "the preference change re-renders the panel");
  assert.equal(editor.pickButton().props.disabled, false);
  unmount();
  const unmounted = editor.rerenders();
  editor.setPref("whenFull", "ignore");
  assert.equal(editor.rerenders(), unmounted, "an unmounted panel stops listening");
  editor.close();
});

test("a Luminance strength saved before the cap is stored back at the cap", () => {
  const editor = openEditor([], { lumStrength: 150 });
  assert.equal(editor.prefs.lumStrength, 100);
  editor.close();
  const plain = openEditor([], { lumStrength: 80 });
  assert.equal(plain.prefs.lumStrength, 80);
  plain.close();
});

test("Pick from image reports its armed state to assistive tech", () => {
  const editor = openEditor();
  assert.equal(editor.pickButton().props["aria-pressed"], false);
  editor.pressPick();
  assert.equal(editor.pickButton().props["aria-pressed"], true);
  editor.close();
});

// ---------------------------------------------------------------------------
// Real-app findings, 2026-11-30, round 3: picks during a cold shader build
// ---------------------------------------------------------------------------

const PICK_SLOW_MS = 1500;
const PICK_GIVE_UP_MS = 30000;

const versionAtLeast = (version, floor) => {
  const [a, b] = [version, floor].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};

test("the manifest asks for the core that has sampleView and notify", () => {
  assert.ok(versionAtLeast(MANIFEST.minAppVersion, "3.2.8"), `minAppVersion ${MANIFEST.minAppVersion}`);
});

test("a pick with no colour to read says so instead of doing nothing", async () => {
  const editor = openEditor();
  editor.sampleWith(() => Promise.resolve(null));
  editor.pressPick();
  await editor.pickOnImage();
  assert.deepEqual(activeSlots(editor.bag), []);
  assert.equal(editor.notices.length, 1, "one notice");
  assert.match(editor.notices[0].message, /colour/);
  editor.close();
});

test("a pick that fails says so instead of doing nothing", async () => {
  const editor = openEditor();
  const warn = console.warn;
  console.warn = () => {};
  try {
    editor.sampleWith(() => Promise.reject(new Error("lost context")));
    editor.pressPick();
    await editor.pickOnImage();
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(activeSlots(editor.bag), []);
  assert.equal(editor.notices.length, 1);
  editor.close();
});

test("a pick on a near-grey spot says why it adds nothing", async () => {
  const editor = openEditor();
  editor.sampleWith(() => Promise.resolve([0.5, 0.5, 0.51]));
  editor.pressPick();
  await editor.pickOnImage();
  assert.deepEqual(activeSlots(editor.bag), []);
  assert.equal(editor.notices.length, 1);
  assert.match(editor.notices[0].message, /grey/);
  editor.close();
});

test("a quick pick lands without a notice", async () => {
  const editor = openEditor();
  editor.pressPick();
  await editor.pickOnImage();
  assert.deepEqual(activeSlots(editor.bag), [0]);
  assert.deepEqual(editor.notices, []);
  editor.close();
});

test("a slow pick says it is under way, then lands and takes the notice down", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const editor = openEditor();
  const waiting = [];
  editor.sampleWith(() => new Promise((resolve) => { waiting.push(resolve); }));
  editor.pressPick();
  await editor.pickOnImage();
  editor.pickDrags.at(-1).onPress({ x: 2, y: 2 }); // a second pick while the first waits
  await settle();
  assert.deepEqual(editor.notices, [], "no notice for a pick that may land in a second");
  t.mock.timers.tick(PICK_SLOW_MS);
  assert.equal(editor.notices.length, 1, "one notice for every waiting pick");
  assert.equal(editor.notices[0].open, true);
  for (const land of waiting) land(UNEDITED.map((v) => v / 255));
  await settle();
  assert.deepEqual(activeSlots(editor.bag), [0, 1], "both picks land");
  assert.equal(editor.notices[0].open, false, "the waiting notice goes once nothing waits");
  assert.equal(editor.notices.length, 1);
  editor.close();
});

test("a pick that never lands gives up and says so, and a late answer adds nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const editor = openEditor();
  let land;
  editor.sampleWith(() => new Promise((resolve) => { land = resolve; }));
  editor.pressPick();
  await editor.pickOnImage();
  t.mock.timers.tick(PICK_GIVE_UP_MS);
  await settle();
  const warning = editor.notices.find((n) => n.tone === "warning");
  assert.ok(warning, "a notice that stays until dismissed");
  assert.match(warning.message, /again/);
  assert.equal(editor.notices.filter((n) => n.open && n !== warning).length, 0, "the waiting notice is gone");
  land(UNEDITED.map((v) => v / 255));
  await settle();
  assert.deepEqual(activeSlots(editor.bag), [], "a pick that gave up adds nothing later");
  assert.deepEqual(editor.commits, []);
  editor.close();
});

test("Preferences and the panel name Range and Smoothness the same way, in plain hints", () => {
  const editor = openEditor([[0.0, 0.9]]);
  const { fields } = editor.registered.settings;
  const field = (key) => fields.find((f) => f.key === key);
  assert.equal(sliderOf(editor, "range").props.label, "Range");
  assert.equal(sliderOf(editor, "soft").props.label, "Smoothness");
  assert.equal(field("defaultRange").label, "Default range");
  assert.equal(field("defaultSmooth").label, "Default smoothness");
  for (const f of fields) {
    assert.doesNotMatch(f.label, /\bsat\b/, `${f.label} spells out saturation`);
    assert.doesNotMatch(f.hint ?? "", /—|freshly/, `${f.key} hint is plain`);
  }
  editor.close();
});

// ---------------------------------------------------------------------------
// Real-app findings, 2026-11-30, round 5: notices that leave a wait untold,
// stack, or stay silent on a full wheel
// ---------------------------------------------------------------------------

const openNotices = (editor) => editor.notices.filter((n) => n.open);

// Mocked time in short steps, so a timer set while time moves also fires.
function advance(t, ms) {
  for (let left = ms; left > 0; left -= 250) t.mock.timers.tick(Math.min(250, left));
}

test("the waiting notice stays up for the whole wait, past core's auto-dismiss", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const editor = openEditor();
  editor.sampleWith(() => new Promise(() => {}));
  editor.pressPick();
  await editor.pickOnImage();
  t.mock.timers.tick(PICK_SLOW_MS);
  const waiting = editor.notices[0];
  assert.ok(waiting?.open, "the waiting notice shows");
  for (let at = PICK_SLOW_MS; at < PICK_GIVE_UP_MS - 500; at += 500) {
    t.mock.timers.tick(500);
    assert.equal(waiting.open, true, `still up ${at + 500} ms after the pick`);
  }
  assert.equal(editor.notices.length, 1, "kept up in place, not shown again as a new bar");
  t.mock.timers.tick(500);
  await settle();
  assert.equal(waiting.open, false, "taken down when the pick gives up");
  assert.ok(openNotices(editor).some((n) => n.tone === "warning"));
  editor.close();
});

test("a second pick while the first still waits is covered by the same notice", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const editor = openEditor();
  editor.sampleWith(() => new Promise(() => {}));
  editor.pressPick();
  await editor.pickOnImage();
  advance(t, PICK_SLOW_MS + AUTO_DISMISS_MS + 1000);
  editor.pickDrags.at(-1).onPress({ x: 2, y: 2 });
  await settle();
  advance(t, PICK_SLOW_MS);
  assert.equal(openNotices(editor).length, 1, "one notice is up for both waiting picks");
  editor.close();
});

test("repeated near-grey picks keep a single notice bar", async () => {
  const editor = openEditor();
  editor.sampleWith(() => Promise.resolve([0.5, 0.5, 0.51]));
  editor.pressPick();
  for (let i = 0; i < 4; i++) await editor.pickOnImage();
  assert.equal(openNotices(editor).length, 1);
  assert.match(openNotices(editor)[0].message, /grey/);
  editor.close();
});

test("a pick with no colour after a near-grey one replaces its notice", async () => {
  const editor = openEditor();
  editor.sampleWith(() => Promise.resolve([0.5, 0.5, 0.51]));
  editor.pressPick();
  await editor.pickOnImage();
  editor.sampleWith(() => Promise.resolve(null));
  await editor.pickOnImage();
  assert.equal(openNotices(editor).length, 1);
  assert.doesNotMatch(openNotices(editor)[0].message, /grey/);
  editor.close();
});

test("a pick that lands takes down the previous pick's notice", async () => {
  const editor = openEditor();
  editor.sampleWith(() => Promise.resolve([0.5, 0.5, 0.51]));
  editor.pressPick();
  await editor.pickOnImage();
  editor.sampleWith(() => Promise.resolve(UNEDITED.map((v) => v / 255)));
  await editor.pickOnImage();
  assert.deepEqual(activeSlots(editor.bag), [0]);
  assert.deepEqual(openNotices(editor), []);
  editor.close();
});

test("filling the wheel by clicking it while Pick is armed ends the pick", () => {
  const editor = openEditor(Array.from({ length: 7 }, (_, i) => [i / 8, 0.7]));
  editor.pressPick();
  assert.ok(editor.pickDrags.at(-1), "armed");
  const view = editor.render(1);
  view.press(view.pointerAt({ x: 94, y: 40 }));
  view.release(view.pointerAt({ x: 94, y: 40 }));
  assert.equal(activeSlots(editor.bag).length, 8);
  assert.equal(editor.pickDrags.at(-1), null, "the pick-drag tool is let go");
  const pick = editor.pickButton();
  assert.equal(pick.props["aria-pressed"], false);
  assert.equal(pick.props.disabled, true);
  editor.close();
});

test("filling the wheel while Move the selected point is set keeps Pick armed", () => {
  const editor = openEditor(Array.from({ length: 7 }, (_, i) => [i / 8, 0.7]), { whenFull: "retarget" });
  editor.pressPick();
  const view = editor.render(1);
  view.press(view.pointerAt({ x: 94, y: 40 }));
  view.release(view.pointerAt({ x: 94, y: 40 }));
  assert.equal(activeSlots(editor.bag).length, 8);
  assert.ok(editor.pickDrags.at(-1), "still armed");
  editor.close();
});

test("a pick that lands on a wheel filled while it waited says why it adds nothing", async () => {
  const editor = openEditor(Array.from({ length: 7 }, (_, i) => [i / 8, 0.7]));
  let land;
  editor.sampleWith(() => new Promise((resolve) => { land = resolve; }));
  editor.pressPick();
  await editor.pickOnImage();
  const view = editor.render(1);
  view.press(view.pointerAt({ x: 94, y: 40 }));
  view.release(view.pointerAt({ x: 94, y: 40 }));
  const before = JSON.stringify(editor.bag);
  const steps = editor.commits.length;
  land(UNEDITED.map((v) => v / 255));
  await settle();
  assert.equal(JSON.stringify(editor.bag), before, "nothing moved");
  assert.equal(editor.commits.length, steps, "no undo step");
  assert.equal(openNotices(editor).length, 1);
  assert.match(openNotices(editor)[0].message, /All 8 points are in use/);
  editor.close();
});

// ---------------------------------------------------------------------------
// Languages (Safelight 3.2.11, #326): the panel and its notices read their text
// through api.i18n, keyed by the English; what the extension registers (the
// panel's title, Preferences) Safelight translates under the same keys. Every
// locale file translates every key the extension shows.
// ---------------------------------------------------------------------------

const LOCALES = new URL("./locales/", import.meta.url);
const locale = (code) => JSON.parse(readFileSync(new URL(`${code}.json`, LOCALES), "utf8"));
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

// Every key the extension shows: what it registers, what its panel asks for with
// no point, some points and a full wheel under either preference, and every
// notice a pick can raise.
async function shownKeys(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const keys = new Set([MANIFEST.name]);
  const collect = (editor) => { for (const k of editor.asked) keys.add(k); };
  const FULL = Array.from({ length: 8 }, (_, i) => [i / 8, 0.7]);

  const registered = openEditor();
  const { panel, settings } = registered.registered;
  keys.add(panel.title);
  keys.add(settings.title);
  for (const f of settings.fields) {
    keys.add(f.label);
    if (f.hint) keys.add(f.hint);
    for (const o of f.options ?? []) keys.add(o.label);
  }
  registered.render(1);
  collect(registered);
  registered.close();

  for (const [saved, prefs] of [[SAVED, {}], [FULL, {}], [FULL, { whenFull: "retarget" }]]) {
    const editor = openEditor(saved, prefs);
    editor.render(1);
    collect(editor);
    editor.close();
  }

  for (const answer of [null, [0.5, 0.5, 0.51]]) {
    const editor = openEditor();
    editor.sampleWith(() => Promise.resolve(answer));
    editor.pressPick();
    await editor.pickOnImage();
    collect(editor);
    editor.close();
  }

  const full = openEditor(FULL.slice(0, 7));
  let land;
  full.sampleWith(() => new Promise((resolve) => { land = resolve; }));
  full.pressPick();
  await full.pickOnImage();
  const view = full.render(1);
  view.press(view.pointerAt({ x: 94, y: 40 }));
  view.release(view.pointerAt({ x: 94, y: 40 }));
  land(UNEDITED.map((v) => v / 255));
  await settle();
  collect(full);
  full.close();

  const slow = openEditor();
  slow.sampleWith(() => new Promise(() => {}));
  slow.pressPick();
  await slow.pickOnImage();
  advance(t, PICK_GIVE_UP_MS);
  await settle();
  collect(slow);
  slow.close();
  return keys;
}

test("the manifest declares the languages it ships, and needs the Safelight that reads them", () => {
  const files = readdirSync(LOCALES).map((f) => f.replace(/\.json$/, "")).sort();
  assert.deepEqual([...MANIFEST.languages.available].sort(), files);
  assert.equal(MANIFEST.minAppVersion, "3.2.11");
});

test("every key it shows is translated in every language, with the same placeholders", async (t) => {
  const keys = [...(await shownKeys(t))].sort();
  for (const code of MANIFEST.languages.available) {
    const table = locale(code);
    assert.deepEqual(keys.filter((k) => !(k in table)), [], `${code} is missing`);
    assert.deepEqual(Object.keys(table).filter((k) => !keys.includes(k)), [], `${code} has unused`);
    for (const k of keys) assert.deepEqual(placeholders(table[k]), placeholders(k), `${code} ${k}`);
  }
});

test("the panel reads in the language in use, and keeps History's step names in English", () => {
  const fr = locale("fr");
  const editor = openEditor(SAVED, {}, { language: "fr", messages: fr });
  const tree = panelTree(editor);
  const root = editor.registered.panel.component();
  assert.equal(root.props.title, fr[MANIFEST.name]);
  assert.equal(root.props.id, MANIFEST.name, "the panel keeps its open state under the English name");
  assert.equal(sliderOf(editor, "range").props.label, fr.Range);
  assert.equal(sliderOf(editor, "hue").props.label, fr.Hue);
  const sections = tree.filter((n) => n.type === "Section");
  assert.deepEqual(sections.map((n) => n.props.title), [fr.Selection, fr.Adjust]);
  const texts = [...walk(root)].filter((n) => typeof n === "string");
  assert.ok(texts.includes("1 sur 3"), texts.join(" | "));
  assert.ok(texts.includes(` ${fr["Pick from image"]}`));
  assert.equal(wheelOf(tree).props.title, fr["Click to add a colour point, drag one to move it, double-click one to remove it"]);
  sliderOf(editor, "range").props.onCommit();
  assert.deepEqual(editor.commits, ["Colour point range"]);
  editor.close();
});

test("a pick's notice reads in the language in use", async () => {
  const de = locale("de");
  const editor = openEditor(Array.from({ length: 8 }, (_, i) => [i / 8, 0.7]), {}, { language: "de", messages: de });
  const pick = editor.pickButton();
  assert.equal(pick.props.title, "Alle 8 Punkte sind belegt. Doppelklicken Sie auf einen im Farbrad, um ihn zu entfernen");
  editor.close();
  const grey = openEditor([], {}, { language: "de", messages: de });
  grey.sampleWith(() => Promise.resolve([0.5, 0.5, 0.51]));
  grey.pressPick();
  await grey.pickOnImage();
  assert.equal(grey.notices[0].message, de["That spot is too close to grey to select. Pick a more colourful one."]);
  grey.close();
});

// ---------------------------------------------------------------------------
// Point colour (#398): each point listed by its swatch, its colour fine-tuned
// in core's Colour field, a lightness band, Show and Delete.
// ---------------------------------------------------------------------------

const swatchesOf = (editor) => panelTree(editor).find((n) => n.type === "ColourSwatches");
const fieldOf = (editor) => panelTree(editor).find((n) => n.type === "ColourField");
const buttonOf = (editor, label) =>
  panelTree(editor).find((n) => n.type === "Button" && [...walk(n.children)].includes(label));

test("each point is listed by a swatch of the colour it selects, and a swatch selects its point", () => {
  const editor = openEditor(SAVED);
  editor.bag[KC(1)] = [0.25, 1, 0, 0];
  const swatches = swatchesOf(editor);
  assert.deepEqual(swatches.props.items.map((s) => s.id), ["0", "1", "2"]);
  assert.deepEqual(swatches.props.items.map((s) => s.label), ["Point 1", "Point 2", "Point 3"]);
  assert.equal(swatches.props.items[0].colour, "rgb(242, 13, 13)", "red at its saturation, lightness 50");
  const [r, g, b] = swatches.props.items[1].colour.match(/\d+/g).map(Number);
  near(rgb2hsl(r / 255, g / 255, b / 255)[2], 0.25, 0.01, "a picked point's swatch carries its lightness");
  assert.equal(swatches.props.value, "0");
  swatches.props.onChange("2");
  assert.equal(swatchesOf(editor).props.value, "2");
  assert.equal(sliderOf(editor, "range").props.value, 40);
  editor.close();
});

test("an empty photo lists no swatches", () => {
  const editor = openEditor();
  assert.equal(swatchesOf(editor), undefined);
  editor.close();
});

test("the Colour field moves the selected point and samples the photo without this extension's points", () => {
  const editor = openEditor(SAVED);
  const field = fieldOf(editor);
  near(field.props.hue, 0, 1e-9, "hue in degrees");
  near(field.props.saturation, 90, 1e-9, "saturation in percent");
  assert.equal(field.props.lightness, 50, "a point saved before lightness reads as 50");
  assert.deepEqual(field.props.pick, { paramBag: { [KCOUNT]: 0 } });
  field.props.onChange({ hue: 120, saturation: 40, lightness: 30 });
  near(editor.bag[KA(0)][0], 1 / 3, 1e-9, "hue turns");
  near(editor.bag[KA(0)][1], 0.4, 1e-9, "saturation");
  assert.deepEqual(editor.bag[KA(0)].slice(2), [0.6, 0.5], "range and smoothness kept");
  near(editor.bag[KC(0)][0], 0.3, 1e-9, "lightness");
  field.props.onCommit();
  assert.deepEqual(editor.commits, ["Move colour point"]);
  editor.close();
});

test("a picked point keeps the lightness it was picked at", async () => {
  const editor = openEditor();
  editor.pressPick();
  await editor.pickOnImage();
  const l = rgb2hsl(...UNEDITED.map((v) => v / 255))[2];
  near(editor.bag[KC(0)][0], l, 1e-9, "target lightness");
  assert.deepEqual(editor.bag[KC(0)].slice(1), [1, 0, 0], "every lightness by default");
  editor.close();
});

test("Lightness range narrows the selection to the point's lightness, and 100 selects every lightness", () => {
  const editor = openEditor(SAVED);
  assert.equal(sliderOf(editor, "light").props.value, 100);
  assert.equal(sliderOf(editor, "light").props.label, "Lightness range");
  sliderOf(editor, "light").props.onChange(30);
  assert.deepEqual(editor.bag[KC(0)], [0.5, 0.3, 0, 1]);
  assert.equal(sliderOf(editor, "light").props.value, 30);
  sliderOf(editor, "light").props.onChange(100);
  assert.deepEqual(editor.bag[KC(0)], [0.5, 1, 0, 0]);
  editor.close();
});

test("Default lightness range is a preference new points start with", async () => {
  const editor = openEditor([], { defaultLightRange: 40 });
  const field = editor.registered.settings.fields.find((f) => f.key === "defaultLightRange");
  assert.equal(field.default, 100);
  assert.equal(field.label, "Default lightness range");
  editor.pressPick();
  await editor.pickOnImage();
  assert.deepEqual(editor.bag[KC(0)].slice(1), [0.4, 0, 1]);
  editor.close();
});

test("the stage weighs a point by lightness only while its band is on", () => {
  const editor = openEditor();
  const { helpers } = editor.registered.stage;
  const weight = helpers.slice(helpers.indexOf("float c2d_w("), helpers.indexOf("void c2d_pt("));
  assert.match(weight, /if \(C\.w > 0\.5\)/);
  assert.match(weight, /abs\(hsl\.z - C\.x\)/);
  editor.close();
});

test("the stage never clips the colour it returns: a colour past the display range keeps its excess", () => {
  const editor = openEditor();
  const { helpers } = editor.registered.stage;
  const apply = helpers.slice(helpers.indexOf("vec3 c2d_apply(vec3 col)"));
  assert.doesNotMatch(apply, /return clamp\(/);
  assert.doesNotMatch(apply, /clamp\(rgb/);
  assert.match(apply, /col \+ \(rgb - cc\)/);
  editor.close();
});

test("Show draws the selected point's selection in the live view only, and lets go when off", () => {
  const editor = openEditor(SAVED);
  const show = buttonOf(editor, "Show");
  assert.equal(show.props.active, false);
  assert.equal(show.props.title, "Show what the selected point selects, as white over black");
  show.props.onClick();
  assert.deepEqual(editor.viewValues.at(-1), { [KSHOW]: 0 });
  assert.equal(buttonOf(editor, "Show").props.active, true);
  swatchesOf(editor).props.onChange("2");
  assert.deepEqual(editor.viewValues.at(-1), { [KSHOW]: 2 });
  buttonOf(editor, "Show").props.onClick();
  assert.equal(editor.viewValues.at(-1), null);
  assert.ok(!Object.keys(editor.bag).includes(KSHOW), "never written to the edit");
  editor.close();
});

test("Show lets go on a photo without the point, and when the extension stops", () => {
  const editor = openEditor(SAVED);
  buttonOf(editor, "Show").props.onClick();
  editor.openPhoto({ [KCOUNT]: 0 });
  assert.equal(editor.viewValues.at(-1), null);
  editor.openPhoto({ [KA(0)]: [0, 0.9, 0.6, 0.5], [KB(0)]: [0, 0, 0, 1], [KCOUNT]: 1 });
  assert.deepEqual(editor.viewValues.at(-1), { [KSHOW]: 0 });
  editor.close();
  assert.equal(editor.viewValues.at(-1), null);
});

test("Show and Delete are off with no point", () => {
  const editor = openEditor();
  assert.equal(buttonOf(editor, "Show").props.disabled, true);
  assert.equal(buttonOf(editor, "Delete").props.disabled, true);
  editor.close();
});

test("Delete removes the selected point as one undo step", () => {
  const editor = openEditor(SAVED);
  editor.bag[KC(1)] = [0.3, 0.4, 0, 1];
  swatchesOf(editor).props.onChange("1");
  const del = buttonOf(editor, "Delete");
  assert.equal(del.props.title, "Delete the selected point");
  del.props.onClick();
  assert.deepEqual(activeSlots(editor.bag), [0, 2]);
  assert.deepEqual(editor.bag[KC(1)], [0, 0, 0, 0]);
  assert.equal(editor.bag[KCOUNT], 2);
  assert.deepEqual(editor.commits, ["Remove colour point"]);
  editor.close();
});

test("Reset clears each point's lightness band too", () => {
  const editor = openEditor(SAVED);
  editor.bag[KC(0)] = [0.3, 0.4, 0, 1];
  editor.registered.panel.onReset();
  assert.deepEqual(editor.bag[KC(0)], [0, 0, 0, 0]);
  assert.ok(!(KC(1) in editor.writes[0]), "only the keys the photo holds");
  editor.close();
});
