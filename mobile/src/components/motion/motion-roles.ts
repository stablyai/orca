// Fixed-duration motion roles from the motion system. Their own module, so the chunks that only
// need a curve (list primitives) don't carry the table.

/** Every value is in ms; curves are EASE_OUT unless named. */
export const MOTION_ROLES = {
  // From the trigger's corner, never the centre.
  // It swells out of its button with a small overshoot, and shrinks back into it.
  menuOpen: { opacityMs: 140, spring: { dampingRatio: 0.76, duration: 340 }, fromScale: 0.4 },
  menuClose: { opacityMs: 160, scaleMs: 220, toScale: 0.6 },
  // iOS's alert: from slightly large, with no bounce.
  alertIn: { opacityMs: 180, spring: { dampingRatio: 1, duration: 300 }, fromScale: 1.14 },
  alertOut: { ms: 170, toScale: 0.97 },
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
