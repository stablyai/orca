import { MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS } from '../screencast/browser-screencast-request-parameters'
import type { BrowserPoint } from './browser-touch-geometry'
import {
  browserTouchReleaseVelocity,
  recordBrowserTouchSample,
  startBrowserTouchFling,
  type BrowserTouchSample
} from './browser-touch-fling'

const NATIVE_WHEEL_INTERVAL_MS = 24
const NATIVE_WHEEL_BURST_MS = 300

const negateZeroSafe = (value: number): number => (value === 0 ? 0 : -value)

export type BrowserWheelEmitter = (
  point: BrowserPoint,
  screenDx: number,
  screenDy: number,
  gestureId: number,
  singleTouch: boolean
) => void

export type BrowserWheelBatcher = {
  /** Starts a new gesture; true when it caught a running glide. */
  nextGesture: () => boolean
  queueDrag: (
    point: BrowserPoint,
    dx: number,
    dy: number,
    now: number,
    singleTouch?: boolean
  ) => void
  /** Ends a drag; a one-finger drag released at speed glides on through the same emitter. */
  flushDrag: (point: BrowserPoint, now: number, singleTouch?: boolean) => void
  queueNativeWheel: (point: BrowserPoint, deltaX: number, deltaY: number, now: number) => void
  flushNative: (now: number) => void
  reset: () => void
  stopFling: () => boolean
}

// Send the first movement immediately and the trailing distance even if the finger pauses.
function createWheelAccumulator(interval: number, emit: BrowserWheelEmitter) {
  let pending: { point: BrowserPoint; dx: number; dy: number; id: number; touch: boolean } | null =
    null
  let lastFlushAt = -Infinity
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const flush = (now: number): void => {
    clearTimer()
    const batch = pending
    pending = null
    if (batch && (batch.dx !== 0 || batch.dy !== 0)) {
      lastFlushAt = now
      emit(batch.point, batch.dx, batch.dy, batch.id, batch.touch)
    }
  }

  return {
    queue(point: BrowserPoint, dx: number, dy: number, now: number, id: number, touch = false) {
      pending = { point, dx: (pending?.dx ?? 0) + dx, dy: (pending?.dy ?? 0) + dy, id, touch }
      const flushAt = lastFlushAt + interval
      if (now >= flushAt) {
        flush(now)
      } else if (timer === null) {
        timer = setTimeout(() => flush(flushAt), flushAt - now)
      }
    },
    flush,
    reset() {
      clearTimer()
      pending = null
      lastFlushAt = -Infinity
    }
  }
}

export function createBrowserWheelBatcher(emit: BrowserWheelEmitter): BrowserWheelBatcher {
  let gestureId = 0
  let lastNativeAt = -Infinity
  const drag = createWheelAccumulator(MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS, emit)
  const native = createWheelAccumulator(NATIVE_WHEEL_INTERVAL_MS, emit)
  // One-finger travel since the gesture began, sampled for the release velocity.
  let travel = { x: 0, y: 0 }
  let touchSamples: BrowserTouchSample[] = []
  let cancelGlide: (() => void) | null = null

  const stopFling = (): boolean => {
    const gliding = cancelGlide !== null
    cancelGlide?.()
    cancelGlide = null
    return gliding
  }

  // Leaves a running glide alone: a release resets the drag right after launching it.
  const reset = (): void => {
    drag.reset()
    native.reset()
    travel = { x: 0, y: 0 }
    touchSamples = []
    lastNativeAt = -Infinity
  }

  return {
    nextGesture: () => {
      const caught = stopFling()
      reset()
      gestureId += 1
      return caught
    },
    queueDrag: (point, dx, dy, now, singleTouch) => {
      if (singleTouch) {
        travel = { x: travel.x + dx, y: travel.y + dy }
        recordBrowserTouchSample(touchSamples, { ...travel, now })
      } else {
        touchSamples = []
      }
      drag.queue(point, dx, dy, now, gestureId, singleTouch)
    },
    flushDrag: (point, now, singleTouch) => {
      drag.flush(now)
      const velocity = singleTouch ? browserTouchReleaseVelocity(touchSamples, now) : null
      if (velocity) {
        // Glide ticks are already 24ms apart, so they skip the drag throttle; the queue keeps sub-pixels.
        cancelGlide = startBrowserTouchFling(
          velocity,
          (dx, dy) => emit(point, dx, dy, gestureId, true),
          () => {
            cancelGlide = null
          }
        )
      }
    },
    queueNativeWheel: (point, deltaX, deltaY, now) => {
      stopFling()
      if (now - lastNativeAt > NATIVE_WHEEL_BURST_MS) {
        native.flush(now)
        gestureId += 1
      }
      lastNativeAt = now
      // Negate sign so accumulateBrowserWheelDelta preserves scroll direction.
      native.queue(point, negateZeroSafe(deltaX), negateZeroSafe(deltaY), now, gestureId)
    },
    flushNative: native.flush,
    reset,
    stopFling
  }
}
