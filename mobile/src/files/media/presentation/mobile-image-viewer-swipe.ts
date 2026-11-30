import type { PanZoomPoint } from '../../../../../src/shared/document-preview/pan-zoom-view'

const STEP_DISTANCE = 72
export const IMAGE_DISMISS_DISTANCE = 96
const MIN_FLICK_DISTANCE = 20
const FLICK_SPEED = 0.55
const VELOCITY_WINDOW_MS = 80

type Sample = PanZoomPoint & { at: number }
type Axis = 'x' | 'y'

export type MobileImageViewerSwipe = {
  start: Sample
  last: Sample
  axis: Axis | null
  distance: number
  velocity: number
}

export function startMobileImageViewerSwipe(sample: Sample): MobileImageViewerSwipe {
  return { start: sample, last: sample, axis: null, distance: 0, velocity: 0 }
}

export function moveMobileImageViewerSwipe(
  swipe: MobileImageViewerSwipe,
  sample: Sample,
  slop: number,
  releasing = false
): MobileImageViewerSwipe {
  const dx = Math.abs(sample.x - swipe.start.x)
  const dy = Math.abs(sample.y - swipe.start.y)
  const axis = swipe.axis ?? (dx !== dy && Math.max(dx, dy) > slop ? (dx > dy ? 'x' : 'y') : null)
  if (!axis || sample[axis] === swipe.last[axis]) {
    return swipe
  }
  if (releasing && swipe.axis) {
    return { ...swipe, distance: sample[axis] - swipe.start[axis] }
  }
  const elapsed = sample.at - swipe.last.at
  return {
    ...swipe,
    axis,
    last: sample,
    distance: sample[axis] - swipe.start[axis],
    velocity:
      elapsed > 0 && elapsed <= VELOCITY_WINDOW_MS ? (sample[axis] - swipe.last[axis]) / elapsed : 0
  }
}

export function releaseMobileImageViewerSwipe(
  { axis, distance, velocity, last }: MobileImageViewerSwipe,
  at: number
): 'previous' | 'next' | 'dismiss' | null {
  if (!axis || (axis === 'y' && distance <= 0)) {
    return null
  }
  const travel = Math.abs(distance)
  const flick =
    travel >= MIN_FLICK_DISTANCE &&
    at - last.at <= VELOCITY_WINDOW_MS &&
    Math.sign(velocity) === Math.sign(distance) &&
    Math.abs(velocity) >= FLICK_SPEED
  if (!flick && travel < (axis === 'x' ? STEP_DISTANCE : IMAGE_DISMISS_DISTANCE)) {
    return null
  }
  return axis === 'y' ? 'dismiss' : distance > 0 ? 'previous' : 'next'
}
