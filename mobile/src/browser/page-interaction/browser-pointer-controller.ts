import {
  beginBrowserMultiTouch,
  isBrowserZoomed,
  MAX_ZOOM,
  MIN_ZOOM,
  stepBrowserMultiTouch,
  type BrowserMultiTouchState
} from '../screencast/mobile-browser-frame-state'
import {
  latchBrowserTouchAnchor,
  panBrowserZoomWithOverflow,
  type BrowserTouchAnchor,
  type BrowserFrameGeometry,
  type BrowserPoint,
  type BrowserZoomState
} from './browser-touch-geometry'
import { createBrowserWheelBatcher, type BrowserWheelEmitter } from './browser-wheel-batcher'

const TAP_SLOP = 16
const TOUCH_SCROLL_START_SLOP = 6
const SCROLL_START_SLOP = 14
const LONG_PRESS_MS = 550

export type BrowserPointerSample = BrowserPoint & { pointerId: number; now: number }
export type BrowserPointerDownInput = BrowserPointerSample & {
  pointerType: string
  button: number
  isPrimary: boolean
}
export type BrowserNativeWheelInput = BrowserPoint & {
  deltaX: number
  deltaY: number
  ctrlKey: boolean
  now: number
}
export type BrowserPointerControllerDeps = {
  getGeometry: () => BrowserFrameGeometry | null
  getZoom: () => BrowserZoomState
  isPageCovered: () => boolean
  onZoom: (next: BrowserZoomState) => void
  onClick: (point: BrowserPoint, button: 'left' | 'right') => void
  onLongPress: (point: BrowserPoint) => void
  onWheel: BrowserWheelEmitter
}
export type BrowserPointerController = {
  pointerDown: (input: BrowserPointerDownInput) => boolean
  pointerMove: (input: BrowserPointerSample) => void
  pointerUp: (input: BrowserPointerSample) => void
  pointerCancel: (pointerId: number) => void
  wheel: (input: BrowserNativeWheelInput) => void
  cancel: (options?: { suppressUntilRelease?: boolean }) => void
}

const distance = (a: BrowserPoint, b: BrowserPoint): number => Math.hypot(a.x - b.x, a.y - b.y)

/** Pure touch/pen/mouse/wheel gesture state machine for the streamed remote browser surface. */
export function createBrowserPointerController(
  deps: BrowserPointerControllerDeps
): BrowserPointerController {
  const pointers = new Map<number, BrowserPoint & { pointerType: string }>()
  const wheelBatcher = createBrowserWheelBatcher(deps.onWheel)
  let start: (BrowserPoint & { at: number; longPressArmed: boolean }) | null = null
  let prev: BrowserPoint | null = null
  let rightButton: { pointerId: number; start: BrowserPoint } | null = null
  let multiTouch: BrowserMultiTouchState | null = null
  let touchAnchor: BrowserTouchAnchor | null = null
  let scrolling = false
  let rightClickSent = false
  let gestureCancelled = false
  let longPressTimer: ReturnType<typeof setTimeout> | null = null

  const clearLongPressTimer = (): void => {
    if (longPressTimer !== null) {
      clearTimeout(longPressTimer)
      longPressTimer = null
    }
  }
  const activePair = (): [BrowserPoint, BrowserPoint] | null => {
    const [a, b] = pointers.values()
    return a && b ? [a, b] : null
  }
  const startMultiTouch = (): BrowserMultiTouchState | null => {
    const pair = activePair()
    return pair
      ? beginBrowserMultiTouch(pair[0], pair[1], deps.getGeometry(), deps.getZoom())
      : null
  }
  const beginDrag = (point: BrowserPoint, pointerType: string): void => {
    prev = point
    touchAnchor =
      pointerType === 'touch' && !isBrowserZoomed(deps.getZoom())
        ? latchBrowserTouchAnchor(null, point, deps.getGeometry())
        : null
  }
  const resetGestureState = (): void => {
    clearLongPressTimer()
    wheelBatcher.reset()
    start = prev = rightButton = multiTouch = touchAnchor = null
    scrolling = rightClickSent = false
  }
  const cancel = (options?: { suppressUntilRelease?: boolean }): void => {
    wheelBatcher.stopFling()
    resetGestureState()
    if (options?.suppressUntilRelease && pointers.size > 0) {
      gestureCancelled = true
    } else {
      pointers.clear()
      gestureCancelled = false
    }
  }

  const pointerDown = (input: BrowserPointerDownInput): boolean => {
    if (deps.isPageCovered()) {
      return false
    }
    if (input.pointerType === 'mouse' && input.button !== 0) {
      if (input.button === 2) {
        rightButton = { pointerId: input.pointerId, start: { x: input.x, y: input.y } }
        return true
      }
      return false
    }
    // `isPrimary` is scoped per pointerType: evict stale same-type pointers (or any already-cancelled stale pointer) without dropping a live touch from another device.
    if (pointers.size > 0) {
      if (
        !gestureCancelled &&
        ![...pointers.values()].some((p) => p.pointerType === input.pointerType)
      ) {
        return false
      }
      if (input.isPrimary) {
        wheelBatcher.flushNative(input.now)
        cancel()
      }
    } else {
      gestureCancelled = false
    }
    if (gestureCancelled) {
      return false
    }
    wheelBatcher.flushNative(input.now)
    const point: BrowserPoint = { x: input.x, y: input.y }
    pointers.set(input.pointerId, { ...point, pointerType: input.pointerType })

    if (pointers.size >= 2) {
      clearLongPressTimer()
      start = touchAnchor = null
      scrolling = false
      wheelBatcher.nextGesture()
      multiTouch = startMultiTouch()
      return true
    }

    resetGestureState()
    const longPressArmed = input.pointerType !== 'mouse'
    start = { x: input.x, y: input.y, at: input.now, longPressArmed }
    beginDrag(point, input.pointerType)
    // A touch that catches a glide only stops it, as native scrollers do: no tap or long press, but it can drag on.
    if (wheelBatcher.nextGesture() && input.pointerType === 'touch') {
      start = null
    }
    if (longPressArmed) {
      longPressTimer = setTimeout(() => {
        longPressTimer = null
        if (!start || gestureCancelled) {
          return
        }
        rightClickSent = true
        deps.onLongPress({ x: start.x, y: start.y })
      }, LONG_PRESS_MS)
    }
    return true
  }

  const pointerMove = (input: BrowserPointerSample): void => {
    const tracked = pointers.get(input.pointerId)
    if (gestureCancelled || rightClickSent || !tracked) {
      return
    }
    const point: BrowserPoint = { x: input.x, y: input.y }
    pointers.set(input.pointerId, { ...point, pointerType: tracked.pointerType })
    if (pointers.size >= 2) {
      const pair = activePair()
      const mt = (multiTouch ??= startMultiTouch())
      if (!pair || !mt) {
        return
      }
      const step = stepBrowserMultiTouch(
        mt,
        pair[0],
        pair[1],
        deps.getGeometry(),
        SCROLL_START_SLOP,
        input.now
      )
      if (step.kind === 'zoom') {
        clearLongPressTimer()
        wheelBatcher.reset()
        deps.onZoom(step.nextZoom)
      } else if (step.kind === 'scroll') {
        scrolling = true
        wheelBatcher.queueDrag(step.point, step.dx, step.dy, input.now)
      }
      return
    }
    drag(point, input.now, tracked.pointerType === 'touch')
  }

  const drag = (point: BrowserPoint, now: number, touch: boolean): void => {
    const moved = start ? distance(point, start) : Infinity
    if (moved > TAP_SLOP) {
      clearLongPressTimer()
    }
    const geometry = deps.getGeometry()
    const zoom = deps.getZoom()
    const zoomed = isBrowserZoomed(zoom) && geometry !== null
    touchAnchor = touch && !zoomed ? latchBrowserTouchAnchor(touchAnchor, point, geometry) : null
    const slop = touch ? TOUCH_SCROLL_START_SLOP : SCROLL_START_SLOP
    if (!scrolling && moved <= (zoomed ? TAP_SLOP : slop)) {
      return
    }
    const anchor = prev ?? point
    const stepDx = point.x - anchor.x
    const stepDy = point.y - anchor.y
    prev = point
    scrolling = true
    start = null
    if (zoomed) {
      const pan = panBrowserZoomWithOverflow(zoom, stepDx, stepDy, geometry, MIN_ZOOM, MAX_ZOOM)
      if (pan.changed) {
        deps.onZoom(pan.nextZoom)
      }
      if (pan.overflowX !== 0 || pan.overflowY !== 0) {
        wheelBatcher.queueDrag(point, pan.overflowX, pan.overflowY, now)
      }
    } else {
      wheelBatcher.queueDrag(touchAnchor?.point ?? point, stepDx, stepDy, now, touchAnchor !== null)
    }
  }

  const releasePointer = (pointerId: number, up?: BrowserPointerSample): void => {
    if (rightButton?.pointerId === pointerId) {
      const origin = rightButton.start
      rightButton = null
      if (up && !deps.isPageCovered() && distance(up, origin) <= TAP_SLOP) {
        deps.onClick({ x: up.x, y: up.y }, 'right')
      }
      return
    }
    const tracked = pointers.get(pointerId)
    if (!tracked) {
      return
    }
    pointers.delete(pointerId)
    if (pointers.size > 0) {
      const endedPinchAt1x = multiTouch?.mode === 'pinch' && !isBrowserZoomed(deps.getZoom())
      if (up && scrolling && multiTouch?.mode === 'scroll') {
        wheelBatcher.flushDrag(multiTouch.prevMid, up.now)
      }
      multiTouch = start = null
      if (endedPinchAt1x) {
        gestureCancelled = true
        return
      }
      const [remaining] = pointers.values()
      if (pointers.size === 1 && remaining) {
        beginDrag({ x: remaining.x, y: remaining.y }, remaining.pointerType)
      }
      return
    }
    const released = up && !gestureCancelled && !rightClickSent
    if (
      released &&
      tracked.pointerType === 'touch' &&
      (scrolling || (start && distance(up, start) > TAP_SLOP))
    ) {
      drag({ x: up.x, y: up.y }, up.now, true)
    }
    if (released) {
      if (scrolling) {
        wheelBatcher.flushDrag(
          touchAnchor?.point ?? { x: up.x, y: up.y },
          up.now,
          touchAnchor !== null
        )
      }
      wheelBatcher.flushNative(up.now)
    }
    const tap =
      released &&
      !scrolling &&
      start &&
      distance(up, start) <= TAP_SLOP &&
      (!start.longPressArmed || up.now - start.at < LONG_PRESS_MS)
    resetGestureState()
    gestureCancelled = false
    if (tap) {
      deps.onClick({ x: up.x, y: up.y }, 'left')
    }
  }

  const wheel = (input: BrowserNativeWheelInput): void => {
    if (deps.isPageCovered() || input.ctrlKey || (input.deltaX === 0 && input.deltaY === 0)) {
      return
    }
    wheelBatcher.queueNativeWheel({ x: input.x, y: input.y }, input.deltaX, input.deltaY, input.now)
  }

  return {
    pointerDown,
    pointerMove,
    pointerUp: (input) => releasePointer(input.pointerId, input),
    pointerCancel: (pointerId) => releasePointer(pointerId),
    wheel,
    cancel
  }
}
