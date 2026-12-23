import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  MAX_PAN_ZOOM,
  type PanZoomInsets,
  type PanZoomPoint,
  type PanZoomSize,
  type PanZoomView,
  containPanZoomView,
  getFittedPanZoomView,
  getPanZoomFitScale,
  getPanZoomViewOffset,
  panView,
  zoomViewAt
} from '../../../../../src/shared/document-preview/pan-zoom-view'
import { useBackClaim } from '../../../navigation/use-back-claim'

const DOUBLE_TAP_MS = 300
const TAP_SLOP_PX = 10
const DOUBLE_TAP_ZOOM = 2.5
const SWIPE_COMMIT_PX = 56
// Past the last image the drag still follows the finger, but only this far.
const SWIPE_END_RESISTANCE = 0.3

export type MobilePanZoomInsets = PanZoomInsets & { topCornerWidth?: number }

type Geometry = {
  content: PanZoomSize
  viewport: PanZoomSize
  fitScale: number
  insets?: PanZoomInsets
  maxZoom?: number
}
type Pinch = { mid: PanZoomPoint; distance: number }
type Tap = { at: number; point: PanZoomPoint }
// `sideways` is null until the drag leaves tap slop and picks an axis.
type Swipe = { start: PanZoomPoint; sideways: boolean | null }

/** In a set of images: what a sideways swipe at fit steps to. Null at that end. */
export type MobilePanZoomSwipe = { onPrevious: (() => void) | null; onNext: (() => void) | null }

export type MobilePanZoom = {
  setCanvas: (canvas: HTMLDivElement | null) => void
  handlers: Pick<
    React.HTMLAttributes<HTMLDivElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
  >
  /** Rendered pixels per content unit; 1 is actual size. */
  scale: number
  offset: PanZoomPoint | null
}

function geometryOf(
  content: PanZoomSize | null,
  viewport: PanZoomSize | null,
  upscale: boolean,
  insets: MobilePanZoomInsets | undefined,
  resizable: boolean
): Geometry | null {
  if (!content || !viewport) {
    return null
  }
  let fitScale = getPanZoomFitScale(content, viewport, undefined, upscale)
  if (insets?.topCornerWidth) {
    // A narrow image can extend between the controls. Wider images must fit below them.
    const gap = viewport.width - insets.left - insets.right - 2 * insets.topCornerWidth
    const below = getPanZoomFitScale(content, viewport, 0, upscale, insets)
    fitScale = Math.min(fitScale, Math.max(below, gap / content.width))
  }
  return {
    content,
    viewport,
    fitScale,
    insets,
    // Of the document's own size, or of the fit where that is larger.
    maxZoom: resizable ? MAX_PAN_ZOOM / Math.min(1, fitScale) : undefined
  }
}

// Rotation can leave a panned view past the new edges, and insets move the fitted one, so contain against the current geometry.
function containedView(view: PanZoomView | null, g: Geometry): PanZoomView {
  return containPanZoomView(view ?? getFittedPanZoomView(g.content), g)
}

/** Carries a view over to a new size of its content: what is on screen stays there, as large as it is. */
function resizedView(
  view: PanZoomView | null,
  from: Geometry | null,
  to: Geometry | null
): PanZoomView | null {
  if (!view || !from || !to) {
    return null
  }
  const shown = containedView(view, from)
  return { ...shown, zoom: (shown.zoom * from.fitScale) / to.fitScale }
}

function pinchOf(points: PanZoomPoint[]): Pinch {
  const [a, b] = points
  return {
    mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  }
}

/** One pointer stream handles pinch, pan, double-tap and gallery swipes, including in Android WebView. */
export function useMobilePanZoom(
  content: PanZoomSize | null,
  upscale: boolean,
  insets?: MobilePanZoomInsets,
  swipe?: MobilePanZoomSwipe | null,
  /** The content is one document whose size can still change: that keeps the reader's place, and the
   *  zoom limit follows the document's own size instead of the fit, which would drop as it grows. */
  resizable = false
): MobilePanZoom {
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState<PanZoomSize | null>(null)
  // null is the fitted view, so it follows the screen through rotation.
  const [manualView, setManualView] = useState<PanZoomView | null>(null)
  const pointers = useRef(new Map<number, PanZoomPoint>())
  const pinch = useRef<Pinch | null>(null)
  const tap = useRef<{ start: PanZoomPoint; moved: boolean } | null>(null)
  const lastTap = useRef<Tap | null>(null)
  const swiping = useRef<Swipe | null>(null)
  const [swipeX, setSwipeX] = useState(0)
  // Why a ref: callers pass fresh closures every render, and a step must not rebuild the handlers.
  const swipeRef = useRef(swipe)
  useLayoutEffect(() => {
    swipeRef.current = swipe
  }, [swipe])

  const [viewContent, setViewContent] = useState(content)
  if (viewContent?.width !== content?.width || viewContent?.height !== content?.height) {
    setViewContent(content)
    setManualView(
      resizable
        ? resizedView(
            manualView,
            geometryOf(viewContent, viewport, upscale, insets, resizable),
            geometryOf(content, viewport, upscale, insets, resizable)
          )
        : null
    )
  }

  useEffect(() => {
    if (!canvas) {
      return
    }
    // observe() delivers the initial size, so no synchronous measure is needed.
    const observer = new ResizeObserver(() =>
      setViewport({ width: canvas.clientWidth, height: canvas.clientHeight })
    )
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [canvas])

  const geometry = useMemo(
    () => geometryOf(content, viewport, upscale, insets, resizable),
    [content, viewport, upscale, insets, resizable]
  )
  const view = geometry ? containedView(manualView, geometry) : null

  // While zoomed, Back returns to fit; on iOS this also stops the full-screen back swipe from eating a pan.
  useBackClaim(
    manualView && manualView.zoom !== 1
      ? () => {
          setManualView(null)
          return true
        }
      : null
  )

  // A pinch can shrink past fit. Only zoomed-in images need the horizontal drag to pan.
  const swipeable = Boolean(swipe) && (manualView?.zoom ?? 1) <= 1

  const handlers = useMemo<MobilePanZoom['handlers']>(() => {
    const local = (event: React.PointerEvent<HTMLDivElement>): PanZoomPoint => {
      const rect = event.currentTarget.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const zoomAt = (from: PanZoomView, nextZoom: number, anchor: PanZoomPoint, g: Geometry) =>
      zoomViewAt({ ...g, view: from, nextZoom, anchor, contain: true })
    const toggleZoom = (point: PanZoomPoint, g: Geometry): void => {
      setManualView((current) => {
        // A drag at fit leaves a view at zoom 1; that still counts as fitted, so zoom in from where it sits.
        if (current && current.zoom !== 1) {
          return null
        }
        // Prefer actual size when it is a real step up from fit; otherwise a fixed magnification.
        const actual = 1 / g.fitScale
        return zoomAt(containedView(current, g), actual > 1.5 ? actual : DOUBLE_TAP_ZOOM, point, g)
      })
    }
    const endPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
      pointers.current.delete(event.pointerId)
      pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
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
        // An image that has not loaded has no geometry, yet must still let the reader swipe away.
        if (!geometry && !swipeable) {
          return
        }
        event.currentTarget.setPointerCapture(event.pointerId)
        const point = local(event)
        pointers.current.set(event.pointerId, point)
        tap.current = pointers.current.size === 1 ? { start: point, moved: false } : null
        pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
        // A second finger turns the gesture into a pinch for good.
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
          setManualView((current) => {
            const from = containedView(current, geometry)
            // Zoom by the spread and carry the content under the old midpoint to the new one.
            return zoomViewAt({
              ...geometry,
              view: from,
              nextZoom: from.zoom * (next.distance / previousPinch.distance),
              anchor: previousPinch.mid,
              target: next.mid,
              contain: true
            })
          })
          return
        }
        if (pointers.current.size !== 1) {
          return
        }
        const drag = swiping.current
        if (drag) {
          const dx = point.x - drag.start.x
          const dy = point.y - drag.start.y
          if (drag.sideways === null && Math.hypot(dx, dy) > TAP_SLOP_PX) {
            drag.sideways = Math.abs(dx) > Math.abs(dy)
          }
          if (drag.sideways) {
            setSwipeX(dx)
            return
          }
        }
        if (!geometry) {
          return
        }
        const delta = { x: point.x - last.x, y: point.y - last.y }
        setManualView((current) => {
          const from = containedView(current, geometry)
          const next = panView(
            from,
            delta,
            geometry.fitScale * from.zoom,
            geometry.content,
            geometry.viewport,
            geometry.insets
          )
          // A drag with nowhere to go leaves the view fitted, so it still is when the content grows.
          const moved = next.center.x !== from.center.x || next.center.y !== from.center.y
          return current || moved ? next : null
        })
      },
      onPointerUp: endPointer,
      onPointerCancel: endPointer
    }
  }, [geometry, swipeable])

  const scale = geometry && view ? geometry.fitScale * view.zoom : 0
  const offset = geometry && view ? getPanZoomViewOffset(view, geometry.viewport, scale) : null
  const hasNeighbor = Boolean(swipeX < 0 ? swipe?.onNext : swipe?.onPrevious)
  return {
    setCanvas,
    handlers,
    scale,
    offset: offset && {
      x: offset.x + (hasNeighbor ? swipeX : swipeX * SWIPE_END_RESISTANCE),
      y: offset.y
    }
  }
}
