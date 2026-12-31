// One push for the page stack and in-sheet pages, close to iOS: the new screen slides over from the
// right while the one under it drifts a third of the way left and dims a little.
export const PUSH_SLIDE_MS = 300
export const PUSH_CURVE = [0.2, 0.8, 0.2, 1] as const
export const PUSH_EASING_CSS = `cubic-bezier(${PUSH_CURVE.join(', ')})`
export const PUSH_UNDER_SHIFT = 0.3
export const PUSH_UNDER_DIM = 0.12

/** Where a swiped inner page goes when let go at `velocity`: SETTLE_SPRING's own curve, called done with
 *  under a pixel left (345 ms, not 525), so what the page uncovers takes taps sooner. */
export const swipeSettle = (velocity: number) => ({
  dampingRatio: 1,
  duration: 230,
  energyThreshold: 1e-5,
  overshootClamping: true,
  velocity
})
