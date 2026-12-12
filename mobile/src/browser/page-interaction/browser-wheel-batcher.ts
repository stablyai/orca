import type { BrowserPoint } from './browser-touch-geometry'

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
  nextGesture: () => void
  queueDrag: (
    point: BrowserPoint,
    dx: number,
    dy: number,
    now: number,
    singleTouch?: boolean
  ) => void
  flushDrag: (point: BrowserPoint, now: number, singleTouch?: boolean) => void
  queueNativeWheel: (point: BrowserPoint, deltaX: number, deltaY: number, now: number) => void
  flushNative: (now: number) => void
  reset: () => void
}

/** Throttles drag and high-rate trackpad wheel bursts to one 24ms cadence with zero idle wakeups. */
export function createBrowserWheelBatcher(emit: BrowserWheelEmitter): BrowserWheelBatcher {
  let gestureId = 0
  let dragAcc = { x: 0, y: 0 }
  let lastDragAt = -Infinity
  let lastNativeAt = -Infinity
  let lastNativeFlushAt = -Infinity
  let nativePending: { point: BrowserPoint; dx: number; dy: number } | null = null
  let nativeTimer: ReturnType<typeof setTimeout> | null = null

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

  const reset = (): void => {
    clearNativeTimer()
    nativePending = null
    dragAcc = { x: 0, y: 0 }
    lastDragAt = -Infinity
    lastNativeAt = -Infinity
    lastNativeFlushAt = -Infinity
  }

  return {
    nextGesture: () => {
      reset()
      gestureId += 1
    },
    queueDrag: (point, dx, dy, now, singleTouch) => {
      dragAcc.x += dx
      dragAcc.y += dy
      if (now - lastDragAt >= WHEEL_INTERVAL_MS) {
        flushDragAt(point, WHEEL_MIN_DELTA, now, singleTouch)
      }
    },
    flushDrag: (point, now, singleTouch) =>
      flushDragAt(point, WHEEL_FLUSH_MIN_DELTA, now, singleTouch),
    queueNativeWheel: (point, deltaX, deltaY, now) => {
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
    reset
  }
}
