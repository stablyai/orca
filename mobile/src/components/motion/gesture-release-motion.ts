// How a released drag (row, panel, sheet) decides and settles. The settle spring itself is
// SETTLE_SPRING in sheet-motion-values.ts.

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
