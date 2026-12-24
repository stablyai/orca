import type { BrowserPoint } from './browser-touch-geometry'
import {
  browserTouchReleaseVelocity,
  recordBrowserTouchSample,
  startBrowserTouchFling,
  type BrowserTouchSample
} from './browser-touch-fling'

const WHEEL_INTERVAL_MS = 24
const WHEEL_MIN_DELTA = 8
const WHEEL_FLUSH_MIN_DELTA = 4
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

/** Throttles drag, glide and high-rate trackpad wheel bursts to one 24ms cadence with zero idle wakeups. */
export function createBrowserWheelBatcher(emit: BrowserWheelEmitter): BrowserWheelBatcher {
  let gestureId = 0
  let dragAcc = { x: 0, y: 0 }
  let lastDragAt = -Infinity
  let lastNativeAt = -Infinity
  let lastNativeFlushAt = -Infinity
  let nativePending: { point: BrowserPoint; dx: number; dy: number } | null = null
  let nativeTimer: ReturnType<typeof setTimeout> | null = null
  // One-finger travel since the gesture began, sampled for the release velocity.
  let travel = { x: 0, y: 0 }
  let touchSamples: BrowserTouchSample[] = []
  let cancelGlide: (() => void) | null = null

  const clearNativeTimer = (): void => {
    if (nativeTimer !== null) {
      clearTimeout(nativeTimer)
      nativeTimer = null
    }
  }

  const flushDragAt = (
    point: BrowserPoint,
    minDelta: number,
    now: number,
    singleTouch = false
  ): void => {
    if (Math.abs(dragAcc.x) + Math.abs(dragAcc.y) < minDelta) {
      return
    }
    const { x, y } = dragAcc
    dragAcc = { x: 0, y: 0 }
    lastDragAt = now
    emit(point, x, y, gestureId, singleTouch)
  }

  const flushNative = (now: number): void => {
    clearNativeTimer()
    const pending = nativePending
    if (!pending) {
      return
    }
    nativePending = null
    lastNativeFlushAt = now
    emit(pending.point, pending.dx, pending.dy, gestureId, false)
  }

  const stopFling = (): boolean => {
    const gliding = cancelGlide !== null
    cancelGlide?.()
    cancelGlide = null
    return gliding
  }

  // Leaves a running glide alone: a release resets the drag right after launching it.
  const reset = (): void => {
    clearNativeTimer()
    nativePending = null
    dragAcc = { x: 0, y: 0 }
    travel = { x: 0, y: 0 }
    touchSamples = []
    lastDragAt = -Infinity
    lastNativeAt = -Infinity
    lastNativeFlushAt = -Infinity
  }

  return {
    nextGesture: () => {
      const caught = stopFling()
      reset()
      gestureId += 1
      return caught
    },
    queueDrag: (point, dx, dy, now, singleTouch) => {
      dragAcc.x += dx
      dragAcc.y += dy
      if (singleTouch) {
        travel = { x: travel.x + dx, y: travel.y + dy }
        recordBrowserTouchSample(touchSamples, { ...travel, now })
      } else {
        touchSamples = []
      }
      if (now - lastDragAt >= WHEEL_INTERVAL_MS) {
        flushDragAt(point, WHEEL_MIN_DELTA, now, singleTouch)
      }
    },
    flushDrag: (point, now, singleTouch) => {
      flushDragAt(point, WHEEL_FLUSH_MIN_DELTA, now, singleTouch)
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
        flushNative(now)
        gestureId += 1
      }
      lastNativeAt = now
      // Negate sign so accumulateBrowserWheelDelta preserves scroll direction.
      const dx = negateZeroSafe(deltaX)
      const dy = negateZeroSafe(deltaY)
      nativePending = nativePending
        ? { point, dx: nativePending.dx + dx, dy: nativePending.dy + dy }
        : { point, dx, dy }
      const elapsed = now - lastNativeFlushAt
      if (elapsed >= WHEEL_INTERVAL_MS) {
        flushNative(now)
      } else if (nativeTimer === null) {
        const flushAt = lastNativeFlushAt + WHEEL_INTERVAL_MS
        nativeTimer = setTimeout(() => flushNative(flushAt), WHEEL_INTERVAL_MS - elapsed)
      }
    },
    flushNative,
    reset,
    stopFling
  }
}
