// Free-spinning wheels and Magic Mouse momentum send events closer together than this.
const WHEEL_IDLE_MS = 200

/** Drops wheel events during a held press and the rest of that spin, so its momentum never becomes a swipe. */
export function createHeldTouchWheelGuard(): (touchHeld: boolean, timeStamp: number) => boolean {
  let lastDroppedAt = Number.NEGATIVE_INFINITY
  return (touchHeld, timeStamp) => {
    if (!touchHeld && timeStamp - lastDroppedAt >= WHEEL_IDLE_MS) {
      return false
    }
    lastDroppedAt = timeStamp
    return true
  }
}
