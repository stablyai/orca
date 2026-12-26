import type React from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import {
  type PanZoomInsets,
  type PanZoomPoint,
  type PanZoomSize,
  type PanZoomView,
  containPanZoomView,
  getFittedPanZoomView,
  panView,
  zoomViewAt
} from '../../../../../src/shared/document-preview/pan-zoom-view'
import {
  beginDismissPointer,
  parkImageViewerDismiss,
  releaseImageViewerDismiss,
  stepImageViewerDismiss,
  type ImageViewerSwipe,
  type MobilePanZoomDismiss
} from '../../../components/image-viewer-swipe'

type StepSwipe = { onPrevious: (() => void) | null; onNext: (() => void) | null } | null | undefined

const DOUBLE_TAP_MS = 300
const TAP_SLOP_PX = 10
const DOUBLE_TAP_ZOOM = 2.5
const SWIPE_COMMIT_PX = 56

export type PanZoomGeometry = {
  content: PanZoomSize
  viewport: PanZoomSize
  fitScale: number
  insets?: PanZoomInsets
}
type Pinch = { mid: PanZoomPoint; distance: number }
type Tap = { at: number; point: PanZoomPoint }
type GallerySwipe = { start: PanZoomPoint; sideways: boolean | null }

export function containedPanZoomView(view: PanZoomView | null, g: PanZoomGeometry): PanZoomView {
  return containPanZoomView(view ?? getFittedPanZoomView(g.content), g)
}

function pinchOf(points: PanZoomPoint[]): Pinch {
  const [a, b] = points
  return {
    mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  }
}

type Handlers = Pick<
  React.HTMLAttributes<HTMLDivElement>,
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
>

export function mobilePanZoomHandlers(input: {
  geometry: PanZoomGeometry | null
  swipeable: boolean
  pointers: MutableRefObject<Map<number, PanZoomPoint>>
  pinch: MutableRefObject<Pinch | null>
  tap: MutableRefObject<{ start: PanZoomPoint; moved: boolean } | null>
  lastTap: MutableRefObject<Tap | null>
  swiping: MutableRefObject<GallerySwipe | null>
  dismissSwipe: MutableRefObject<ImageViewerSwipe | null>
  dismissRef: { readonly current: MobilePanZoomDismiss | null }
  swipeRef: { readonly current: StepSwipe }
  manualViewRef: MutableRefObject<PanZoomView | null>
  setManualView: Dispatch<SetStateAction<PanZoomView | null>>
  setSwipeX: Dispatch<SetStateAction<number>>
}): Handlers {
  const {
    geometry,
    swipeable,
    pointers,
    pinch,
    tap,
    lastTap,
    swiping,
    dismissSwipe,
    dismissRef,
    swipeRef,
    manualViewRef,
    setManualView,
    setSwipeX
  } = input
  const updateView = (next: PanZoomView | null): void => {
    manualViewRef.current = next
    setManualView(next)
  }
  const local = (event: React.PointerEvent<HTMLDivElement>): PanZoomPoint => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }
  const zoomAt = (from: PanZoomView, nextZoom: number, anchor: PanZoomPoint, g: PanZoomGeometry) =>
    zoomViewAt({ ...g, view: from, nextZoom, anchor, contain: true })
  const toggleZoom = (point: PanZoomPoint, g: PanZoomGeometry): void => {
    const current = manualViewRef.current
    // A drag at fit leaves a view at zoom 1; that still counts as fitted, so zoom in from where it sits.
    if (current && current.zoom !== 1) {
      updateView(null)
      return
    }
    // Prefer actual size when it is a real step up from fit; otherwise a fixed magnification.
    const actual = 1 / g.fitScale
    updateView(
      zoomAt(containedPanZoomView(current, g), actual > 1.5 ? actual : DOUBLE_TAP_ZOOM, point, g)
    )
  }
  const endPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
    pointers.current.delete(event.pointerId)
    pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
    const release = releaseImageViewerDismiss(
      dismissSwipe.current,
      event.timeStamp,
      event.type === 'pointercancel',
      pointers.current.size
    )
    if (release) {
      dismissSwipe.current = null
      swiping.current = null
      setSwipeX(0)
      tap.current = null
      if (release.cancel) {
        dismissRef.current?.onCancel()
      } else {
        dismissRef.current?.onRelease(release.x, release.y, release.vx, release.vy)
      }
      return
    }
    const swiped = swiping.current
    if (swiped && pointers.current.size === 0) {
      swiping.current = null
      if (swiped.sideways) {
        setSwipeX(0)
        const dx = local(event).x - swiped.start.x
        if (event.type === 'pointerup' && Math.abs(dx) >= SWIPE_COMMIT_PX) {
          const step = dx < 0 ? swipeRef.current?.onNext : swipeRef.current?.onPrevious
          step?.()
        }
      }
    }
    if (event.type !== 'pointerup' || pointers.current.size > 0 || !tap.current) {
      return
    }
    const { start, moved } = tap.current
    tap.current = null
    if (moved || !geometry) {
      return
    }
    const now = event.timeStamp
    const previous = lastTap.current
    if (
      previous &&
      now - previous.at < DOUBLE_TAP_MS &&
      Math.hypot(start.x - previous.point.x, start.y - previous.point.y) < TAP_SLOP_PX * 3
    ) {
      lastTap.current = null
      toggleZoom(start, geometry)
      return
    }
    lastTap.current = { at: now, point: start }
  }
  return {
    onPointerDown: (event) => {
      if (!geometry && !swipeable && !dismissRef.current) {
        return
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      const point = local(event)
      pointers.current.set(event.pointerId, point)
      tap.current = pointers.current.size === 1 ? { start: point, moved: false } : null
      pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
      const started = beginDismissPointer(
        dismissSwipe.current,
        point,
        event.timeStamp,
        pointers.current.size,
        (manualViewRef.current?.zoom ?? 1) === 1,
        Boolean(dismissRef.current)
      )
      dismissSwipe.current = started.swipe
      if (started.cancelTracking) {
        dismissRef.current?.onCancel()
      }
      if (started.pinch) {
        swiping.current = null
        setSwipeX(0)
        return
      }
      swiping.current =
        swipeable && pointers.current.size === 1 ? { start: point, sideways: null } : null
      setSwipeX(0)
    },
    onPointerMove: (event) => {
      const last = pointers.current.get(event.pointerId)
      if (!last) {
        return
      }
      const point = local(event)
      pointers.current.set(event.pointerId, point)
      if (
        tap.current &&
        Math.hypot(point.x - tap.current.start.x, point.y - tap.current.start.y) > TAP_SLOP_PX
      ) {
        tap.current.moved = true
      }
      const previousPinch = pinch.current
      if (previousPinch && pointers.current.size === 2 && geometry) {
        const next = pinchOf([...pointers.current.values()])
        pinch.current = next
        const from = containedPanZoomView(manualViewRef.current, geometry)
        // Zoom by the spread and carry the content under the old midpoint to the new one.
        updateView(
          zoomViewAt({
            ...geometry,
            view: from,
            nextZoom: from.zoom * (next.distance / previousPinch.distance),
            anchor: previousPinch.mid,
            target: next.mid,
            contain: true
          })
        )
        return
      }
      if (pointers.current.size !== 1) {
        return
      }
      const drag = swiping.current
      if (drag && drag.sideways === null) {
        const dx = point.x - drag.start.x
        const dy = point.y - drag.start.y
        if (Math.hypot(dx, dy) > TAP_SLOP_PX) {
          drag.sideways = Math.abs(dx) > Math.abs(dy)
        }
      }
      if (drag?.sideways) {
        dismissSwipe.current = parkImageViewerDismiss(dismissSwipe.current)
        setSwipeX(point.x - drag.start.x)
        return
      }
      const stepped = stepImageViewerDismiss(
        dismissSwipe.current,
        point,
        event.timeStamp,
        pointers.current.size
      )
      dismissSwipe.current = stepped.swipe
      if (stepped.cancel) {
        dismissRef.current?.onCancel()
      }
      if (stepped.translation && dismissRef.current) {
        dismissRef.current.onMove(stepped.translation.x, stepped.translation.y)
        return
      }
      if (!geometry) {
        return
      }
      const delta = { x: point.x - last.x, y: point.y - last.y }
      const from = containedPanZoomView(manualViewRef.current, geometry)
      updateView(
        panView(
          from,
          delta,
          geometry.fitScale * from.zoom,
          geometry.content,
          geometry.viewport,
          geometry.insets
        )
      )
    },
    onPointerUp: endPointer,
    onPointerCancel: endPointer
  }
}
