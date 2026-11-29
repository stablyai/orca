// The app's motion as plain numbers, free of any animation library, so Animated, Reanimated and
// page (WAAPI) callers, and their test mocks, share one source. Page push lives in push-motion.ts.
// No ease-in and no library default curves anywhere: those start slow, at the moment people watch.

export type MotionCurve = readonly [number, number, number, number]

/** Strong ease-out: entrances, exits, press, menus, toasts, fades. */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const
// iOS's sheet curve: a quick start that settles gently, so a sheet arrives without a hard stop.
// Also the side panel, content resizes and list inserts/removals.
export const SHEET_CURVE = [0.32, 0.72, 0, 1] as const

export function cubicBezierCss(curve: MotionCurve): string {
  return `cubic-bezier(${curve.join(', ')})`
}
export const EASE_OUT_CSS = cubicBezierCss(EASE_OUT)
export const SHEET_CURVE_CSS = cubicBezierCss(SHEET_CURVE)

/** Content that grows or shrinks (AutoHeight, disclosure chevrons, composer, prompt slot). */
export const CONTENT_RESIZE_MS = 250
export const SHEET_PRESENT_MS = 480
export const SHEET_DISMISS_MS = 300

/** Fixed-duration roles; every value is in ms, curves are EASE_OUT unless named. */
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
  contentSwap: { spinnerDelayMs: 300, spinnerFadeMs: 150, crossfadeMs: 150 },
  // SHEET_CURVE; siblings close the gap at the same time.
  listChange: { ms: 250 }
} as const

/**
 * Critically damped, so a released sheet, row or panel settles without a bounce. Reanimated 4
 * defaults mass to 4, which turned the old `{ damping, stiffness }` pair into a wobble. Pass the
 * release velocity with it.
 */
export const SETTLE_SPRING = { dampingRatio: 1, duration: 350 } as const
/** Only after a flick: a touch of give, never past the edge. */
export const FLICK_SPRING = { dampingRatio: 0.9, duration: 350, overshootClamping: true } as const
/** Release speed (pt/s) that commits whatever the distance. */
export const COMMIT_VELOCITY = { row: 500, panel: 500, sheet: 800 } as const
/** How much of a drag past an edge still moves the surface. */
export const RUBBER_BAND = { edge: 0.55, sheet: 0.25 } as const
// iOS scroll deceleration per ms, as in UIScrollView.
const RELEASE_DECELERATION = 0.998

/** Where a release at `velocity` (pt/s) would come to rest; commit when this passes the midpoint. */
export function projectedRelease(position: number, velocity: number): number {
  'worklet'
  return position + ((velocity / 1000) * RELEASE_DECELERATION) / (1 - RELEASE_DECELERATION)
}

/**
 * Reduce Motion swaps every slide and scale (sheets, the side panel, page pushes, in-sheet pages,
 * menus) for a cross-fade in place, like iOS; a swipe-away still follows the finger and then fades.
 */
export const REDUCED_MOTION_FADE_MS = 200
export const REDUCED_MOTION_DISMISS_FADE_MS = 150
