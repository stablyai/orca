import { MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS } from '../screencast/browser-screencast-request-parameters'
import type { BrowserPoint } from './browser-touch-geometry'

const VELOCITY_WINDOW_MS = 100
// A finger that rests before lifting lets go without momentum, as native scrollers do.
const STALE_RELEASE_MS = 40
const MIN_FLING_VELOCITY = 0.3
const MAX_FLING_VELOCITY = 6
const STOP_VELOCITY = 0.12
// Native "normal" deceleration: velocity keeps 0.998 of itself per millisecond.
const DECAY_TAU_MS = 500

export type BrowserTouchSample = BrowserPoint & { now: number }

/** Keeps the last 100ms of real movement; a sample at an unchanged position does not restamp it. */
export function recordBrowserTouchSample(
  samples: BrowserTouchSample[],
  sample: BrowserTouchSample
): void {
  const last = samples.at(-1)
  if (last && last.x === sample.x && last.y === sample.y) {
    return
  }
  samples.push(sample)
  while (sample.now - samples[0]!.now > VELOCITY_WINDOW_MS) {
    samples.shift()
  }
}

/** Screen px/ms at release, capped, or null when too slow or the finger rested before lifting. */
export function browserTouchReleaseVelocity(
  samples: readonly BrowserTouchSample[],
  now: number
): BrowserPoint | null {
  const first = samples[0]
  const last = samples.at(-1)
  if (!first || !last || now - last.now > STALE_RELEASE_MS || last.now <= first.now) {
    return null
  }
  const dt = last.now - first.now
  const vx = (last.x - first.x) / dt
  const vy = (last.y - first.y) / dt
  const speed = Math.hypot(vx, vy)
  if (speed < MIN_FLING_VELOCITY) {
    return null
  }
  const cap = Math.min(1, MAX_FLING_VELOCITY / speed)
  return { x: vx * cap, y: vy * cap }
}

/** Emits exponentially decaying screen deltas at the stream cadence until the glide stops. */
export function startBrowserTouchFling(
  velocity: BrowserPoint,
  emit: (dx: number, dy: number) => void,
  onDone: () => void,
  clock: () => number = () => performance.now()
): () => void {
  const durationMs = DECAY_TAU_MS * Math.log(Math.hypot(velocity.x, velocity.y) / STOP_VELOCITY)
  const startedAt = clock()
  let travelled = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const tick = (): void => {
    const elapsed = Math.min(clock() - startedAt, durationMs)
    // Integrate the closed form so timer jitter never changes the total distance.
    const reached = 1 - Math.exp(-elapsed / DECAY_TAU_MS)
    const step = (reached - travelled) * DECAY_TAU_MS
    travelled = reached
    emit(velocity.x * step, velocity.y * step)
    if (elapsed >= durationMs) {
      timer = null
      onDone()
      return
    }
    timer = setTimeout(tick, MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS)
  }
  timer = setTimeout(tick, MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS)
  return () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
}
