# Interactive demos and simulations

For "show me how X works", "let me play with Y", simulations, step-throughs, calculators,
algorithm walk-throughs and animated explainers.

## Shape

- Controls first, then the result they drive, then (if any) the follow-up buttons. Keep the
  explanation in your reply; the page carries short labels and live readouts only.
- One idea per visual. Two to five controls is plenty; more becomes a dashboard (see `chart.md`).
- Start in a meaningful state: sensible defaults, the first step already drawn, a result already
  computed. Never a blank canvas waiting for "Start".
- Every control shows its current value next to it (`<output>` or a `<span>`), updated on `input`,
  not only on `change`, so dragging a slider updates live.

## Controls

- Sliders: `<input type="range" min max step value>` with a `<label>` and a readout. Pick `step`
  so values come out round; still format every number you display (`toFixed`, `Math.round`,
  `Intl.NumberFormat`), since `0.1 + 0.2` prints `0.30000000000000004`.
- Step-throughs: "Back" and "Next" buttons plus "Step 2 of 6"; disable Back on the first step and
  Next on the last. Left/Right arrow keys may also step when the visual's own area has focus
  (`tabindex="0"` on it), never on the whole document.
- Play/pause for anything that runs on its own, with the paused state reachable by keyboard.
  A "Reset" button restores the starting state.
- Toggles: checkboxes or a row of buttons with `aria-pressed`.

## Drawing

- SVG for diagrams and anything with text; `<canvas>` for many moving particles or pixels.
- Canvas: size its backing store to `devicePixelRatio` so it stays sharp, and redraw on resize
  (a `ResizeObserver` on its wrapper). Give its wrapper an explicit height in px; Orca fits the
  frame to the page, so a canvas sized from the viewport would never settle.
- Canvas can't read CSS variables directly: read the theme colours with `getComputedStyle`
  (with fallbacks) and read them again when `<html>`'s `dark` class changes.
- Keep the height stable while the user interacts: reserve the space a step or result needs up
  front (fixed-height stage, `min-height`), instead of letting each step grow and shrink the page.

## Animation

- Drive animation with `requestAnimationFrame`, using elapsed time, not frame counts.
- Under `prefers-reduced-motion: reduce`, don't run continuous motion: draw the end state, and
  let Next/Play advance one step per press.
- Pause the loop when the canvas leaves the view (`IntersectionObserver`) or the page is hidden
  (`visibilitychange`), and resume where it stopped.

## Asking you

Use `sendPrompt` only for a question the page can't answer itself, phrased with the current
state: `sendPrompt('At a 7% rate the balance doubles in about 10 years. Why does the rule of 72 work?')`.
Typical: one or two "Ask about this ↗" buttons under the result.
