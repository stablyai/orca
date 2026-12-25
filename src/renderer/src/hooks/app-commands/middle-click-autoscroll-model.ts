export const MIDDLE_CLICK_AUTOSCROLL_DEAD_ZONE_PX = 8
const SPEED_PX_PER_SECOND_PER_PX = 10
const MAX_SPEED_PX_PER_SECOND = 3200
const MAX_FRAME_MS = 32

export type MiddleClickAutoscrollPosition = {
  scrollLeft: number
  scrollTop: number
}

/** Chrome-style speed: nothing inside the dead zone, then proportional to distance past it, capped. */
export function getMiddleClickAutoscrollScrollPosition(args: {
  anchorX: number
  anchorY: number
  pointerX: number
  pointerY: number
  scrollLeft: number
  scrollTop: number
  maxScrollLeft: number
  maxScrollTop: number
  elapsedMs: number
}): MiddleClickAutoscrollPosition | null {
  const elapsedMs = Math.max(0, Math.min(MAX_FRAME_MS, args.elapsedMs))
  if (elapsedMs <= 0) {
    return null
  }
  const scrollLeft = stepAxis(
    args.pointerX - args.anchorX,
    args.scrollLeft,
    Math.max(0, args.maxScrollLeft),
    elapsedMs
  )
  const scrollTop = stepAxis(
    args.pointerY - args.anchorY,
    args.scrollTop,
    Math.max(0, args.maxScrollTop),
    elapsedMs
  )
  if (scrollLeft === args.scrollLeft && scrollTop === args.scrollTop) {
    return null
  }
  return { scrollLeft, scrollTop }
}

function stepAxis(offset: number, current: number, max: number, elapsedMs: number): number {
  const distance = Math.abs(offset) - MIDDLE_CLICK_AUTOSCROLL_DEAD_ZONE_PX
  if (distance <= 0 || max <= 0) {
    return current
  }
  const speed = Math.min(MAX_SPEED_PX_PER_SECOND, distance * SPEED_PX_PER_SECOND_PER_PX)
  const delta = Math.sign(offset) * speed * (elapsedMs / 1000)
  return Math.max(0, Math.min(max, current + delta))
}
