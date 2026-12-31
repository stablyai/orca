// Fixed-duration motion roles from the motion system. Their own module, so the chunks that only
// need a curve (list primitives) don't carry the table.

/** Every value is in ms; curves are EASE_OUT unless named. */
export const MOTION_ROLES = {
  // From the trigger's corner, never the centre.
  menuOpen: { opacityMs: 120, scaleMs: 200, fromScale: 0.96 },
  menuClose: { opacityMs: 150, toScale: 0.98 },
  // Rises from the bottom.
  toastIn: { ms: 250, fromTranslateY: 8 },
  toastOut: { opacityMs: 150 },
  // Send/Stop, mic, copy→check: both layers cross-fade, from the live value.
  controlSwap: { ms: 150, fromScale: 0.9 },
  // A wait shorter than spinnerDelayMs shows nothing, and the content cuts in.
  contentSwap: { spinnerDelayMs: 300, spinnerFadeMs: 150, crossfadeMs: 150, crossfadeOutMs: 120 },
  // SHEET_CURVE; siblings close the gap at the same time.
  listChange: { ms: 250 }
} as const
