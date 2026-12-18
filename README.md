# Continuous 2D Colour Editor

A continuous colour editor for [Safelight](https://github.com/anthonyreimche/Safelight): a point-based alternative to a fixed 8-band HSL mixer.

Instead of eight preset hue buckets, you drop **points anywhere on a hue/saturation wheel**. Each point selects a smooth *2D* region of colour — a disc on the chromaticity plane, with its own size and softness — and reshapes that region's **hue, saturation and luminance**. Where points overlap, their adjustments add up. It's the right tool when the colour you want to push sits between the stock bands, or when you want to isolate "the saturated blues" without touching the pale ones.

## Using it

- Open the **Continuous 2D Colour Editor** panel in Develop (right rail, or the View menu).
- **Click the wheel** to drop a colour point. Its angle is the hue, its distance from the centre is the saturation — so a point near the rim targets vivid colours, one near the centre targets muted ones. Hue runs clockwise, as on the Colour Grading wheels.
- **Pick from image**: click the eyedropper button, then click anywhere on the photo to drop a point at that colour. The pick reads the photo as this extension receives it, so picking a colour another point has already moved lands on the original colour, the one the points select. It stays armed for multiple picks — press Esc or click the button again to stop. With **Add nothing** (below), the pick or wheel click that uses the 8th point also ends picking. Hold Ctrl/⌘ (or Space) to pan/zoom while picking. A pick that adds nothing says why: off the photo, a near-grey spot, all points in use, or, right after a photo opens, a photo still building its adjustments.
- **Drag a point** to retarget it; **click a point** to select it (the selected point has a white halo). **Double-click a point** to remove it.
- Each point is listed above the wheel by a **swatch** of the colour it selects; click a swatch to select its point.
- **Colour** shows the selected point's colour. Open it to fine-tune the hue, saturation and lightness the point selects, type a hex, or use its eyedropper to move the point to a colour on the photo.
- **Show** draws what the selected point selects as white over black, in the live view only. **Delete** removes the selected point.
- With a point selected, use the sliders:
  - **Range** — how wide a colour region the point covers.
  - **Smoothness** — how soft the selection's edges are.
  - **Lightness range** — how far from the point's lightness a colour can be and still be selected, so a point can take the dark greens and leave the light ones. At 100 (the default) it selects every lightness.
  - **Hue / Saturation / Luminance** — the adjustment applied to the selected region.
- To clear every point, right-click the panel header and choose **Reset to defaults**.

Up to 8 points per photo. Once all 8 are used, clicking the wheel adds nothing and **Pick from image** is off until you remove one. The **When all points are used** preference can instead move the selected point to the clicked or picked colour. Everything saves with the edit and undoes/redoes like any slider; each step in History names what changed (Add colour point, Move colour point, Colour point hue…), and its tooltip names the point.

## Preferences

Under Preferences › Extensions › Continuous 2D Colour Editor:

- **Luminance strength** — how hard the Luminance slider lifts or drops brightness (0–100, default 60, the built-in HSL mixer's strength). At 100, Luminance −100 reaches black.
- **Neutral protection** — pixels below this saturation are left untouched, so greys aren't tinted (default 10).
- **Default range**, **Default smoothness** and **Default lightness range** — the Range, Smoothness and Lightness range a new point starts with.
- **When all points are used** — **Add nothing** (default) or **Move the selected point**.

## Languages

From 1.1.0, on Safelight 3.2.11 or newer, the panel, its notices and Preferences › Extensions › Continuous 2D Colour Editor follow Safelight's language: English, French, German, Simplified Chinese and Traditional Chinese. The translations are in `locales/`, keyed by the English text. History's step names stay in English, because they are saved with the edit.

## Colour science

Selection is a smooth radial falloff in the hue–saturation disc, narrowed by the point's lightness band when its Lightness range is under 100, so there are no hard band edges. Colours past the display's range keep their excess: a point reshapes the colour as clipped and carries the rest through. The adjustments use the same model as Safelight's built‑in HSL mixer: near‑neutral pixels are protected (greys aren't tinted), hue rotates in HSL, saturation is anchored to true luminance, and luminance is a hue‑preserving gain. The work runs per‑pixel on the GPU as a registered processing stage in the display‑adjust phase, so it applies live in Develop and on export.

## Installing

- **From the store:** open Safelight's Extensions window, search the open source extension library for **Continuous 2D Colour Editor**, and install it.
- **Locally (for development):** this extension is a single self‑contained ESM bundle with no build step. Enable **Developer Tools** in the Extensions manager and point its dev folder at this repository; Safelight will load `index.js` directly. `npm test` runs the tests.

## Licence

MIT © 2026 Anthony Reimche
