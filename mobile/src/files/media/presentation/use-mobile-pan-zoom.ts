import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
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
import {
  moveMobileImageViewerSwipe,
  releaseMobileImageViewerSwipe,
  startMobileImageViewerSwipe,
  type MobileImageViewerSwipe
} from './mobile-image-viewer-swipe'

const DOUBLE_TAP_MS = 300
const TAP_SLOP_PX = 10
const DOUBLE_TAP_ZOOM = 2.5

type Geometry = { content: PanZoomSize; viewport: PanZoomSize; fitScale: number }
type Pinch = { mid: PanZoomPoint; distance: number }
type Tap = { at: number; point: PanZoomPoint }

export type MobilePanZoomViewerGestures = {
  move: (axis: 'x' | 'y', distance: number) => void
  finish: (action: ReturnType<typeof releaseMobileImageViewerSwipe>) => void
  reset: () => void
}

export type MobilePanZoom = {
  setCanvas: (canvas: HTMLDivElement | null) => void
  handlers: Pick<
    React.HTMLAttributes<HTMLDivElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onLostPointerCapture'
  >
  /** Rendered pixels per content unit; 1 is actual size. */
  scale: number
  offset: PanZoomPoint | null
}

function pinchOf(points: PanZoomPoint[]): Pinch {
  const [a, b] = points
  return {
    mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  }
}

/** Fit, pinch zoom at the fingers, drag to pan and double-tap to zoom, with pointer events so Android gets it too. */
export function useMobilePanZoom(
  content: PanZoomSize | null,
  upscale: boolean,
  viewerGestures?: MobilePanZoomViewerGestures
): MobilePanZoom {
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState<PanZoomSize | null>(null)
  // null is the fitted view, so it follows the screen through rotation.
  const [manualView, setManualView] = useState<PanZoomView | null>(null)
  const pointers = useRef(new Map<number, PanZoomPoint>())
  const pinch = useRef<Pinch | null>(null)
  const tap = useRef<{ start: PanZoomPoint; moved: boolean } | null>(null)
  const lastTap = useRef<Tap | null>(null)
  const swipe = useRef<MobileImageViewerSwipe | null>(null)

  const [viewContent, setViewContent] = useState(content)
  if (viewContent?.width !== content?.width || viewContent?.height !== content?.height) {
    setViewContent(content)
    setManualView(null)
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

  const geometry = useMemo<Geometry | null>(
    () =>
      content && viewport
        ? {
            content,
            viewport,
            fitScale: getPanZoomFitScale(content, viewport, undefined, upscale)
          }
        : null,
    [content, viewport, upscale]
  )
  // Rotation can leave a panned view past the new edges; contain it against the current viewport.
  const view =
    manualView && geometry
      ? containPanZoomView(manualView, geometry)
      : content
        ? getFittedPanZoomView(content)
        : null

  // While zoomed, Back returns to fit; on iOS this also stops the full-screen back swipe from eating a pan.
  useBackClaim(
    manualView && manualView.zoom !== 1
      ? () => {
          setManualView(null)
          return true
        }
      : null
  )

  const zoom = view?.zoom ?? 1
  const handlers = useMemo<MobilePanZoom['handlers']>(() => {
    const local = (event: React.PointerEvent<HTMLDivElement>): PanZoomPoint => {
      const rect = event.currentTarget.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const sample = (event: React.PointerEvent<HTMLDivElement>) => ({
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp
    })
    const zoomAt = (from: PanZoomView, nextZoom: number, anchor: PanZoomPoint, g: Geometry) =>
      zoomViewAt({ ...g, view: from, nextZoom, anchor, contain: true })
    const toggleZoom = (point: PanZoomPoint, g: Geometry): void => {
      setManualView((current) => {
        // A drag at fit leaves a view at zoom 1; that still counts as fitted.
        if (current && current.zoom !== 1) {
          return null
        }
        // Prefer actual size when it is a real step up from fit; otherwise a fixed magnification.
        const actual = 1 / g.fitScale
        return zoomAt(
          getFittedPanZoomView(g.content),
          actual > 1.5 ? actual : DOUBLE_TAP_ZOOM,
          point,
          g
        )
      })
    }
    const endPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
      if (!pointers.current.has(event.pointerId)) {
        return
      }
      pointers.current.delete(event.pointerId)
      pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
      const dragged = swipe.current
      swipe.current = null
      if (event.type !== 'pointerup') {
        tap.current = null
        lastTap.current = null
        if (dragged?.axis) {
          viewerGestures?.finish(null)
        }
        return
      }
      if (dragged && viewerGestures) {
        const ended = moveMobileImageViewerSwipe(dragged, sample(event), TAP_SLOP_PX, true)
        if (ended.axis) {
          lastTap.current = null
          tap.current = null
          viewerGestures.move(ended.axis, ended.distance)
          viewerGestures.finish(releaseMobileImageViewerSwipe(ended, event.timeStamp))
          return
        }
      }
      if (pointers.current.size > 0 || !tap.current) {
        return
      }
      const { start, moved } = tap.current
      tap.current = null
      const end = local(event)
      if (moved || !geometry || Math.hypot(end.x - start.x, end.y - start.y) > TAP_SLOP_PX) {
        lastTap.current = null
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
        if ((!geometry && !viewerGestures) || (viewerGestures && event.button !== 0)) {
          return
        }
        event.currentTarget.setPointerCapture(event.pointerId)
        const point = local(event)
        pointers.current.set(event.pointerId, point)
        tap.current = pointers.current.size === 1 ? { start: point, moved: false } : null
        pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
        if (pointers.current.size > 1) {
          lastTap.current = null
        }
        if (viewerGestures) {
          viewerGestures.reset()
          swipe.current =
            pointers.current.size === 1 && zoom === 1
              ? startMobileImageViewerSwipe(sample(event))
              : null
        }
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
        if (swipe.current && viewerGestures) {
          const moved = moveMobileImageViewerSwipe(swipe.current, sample(event), TAP_SLOP_PX)
          swipe.current = moved
          if (moved.axis) {
            viewerGestures.move(moved.axis, moved.distance)
          }
          return
        }
        if (!geometry) {
          return
        }
        const previousPinch = pinch.current
        if (previousPinch && pointers.current.size === 2) {
          const next = pinchOf([...pointers.current.values()])
          pinch.current = next
          setManualView((current) => {
            const from = current
              ? containPanZoomView(current, geometry)
              : getFittedPanZoomView(geometry.content)
            const nextZoom = from.zoom * (next.distance / previousPinch.distance)
            // Zoom by the spread and carry the content under the old midpoint to the new one.
            return zoomViewAt({
              ...geometry,
              view: from,
              nextZoom: viewerGestures ? Math.max(1, nextZoom) : nextZoom,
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
        const delta = { x: point.x - last.x, y: point.y - last.y }
        setManualView((current) => {
          const from = current
            ? containPanZoomView(current, geometry)
            : getFittedPanZoomView(geometry.content)
          return panView(
            from,
            delta,
            geometry.fitScale * from.zoom,
            geometry.content,
            geometry.viewport
          )
        })
      },
      onPointerUp: endPointer,
      onPointerCancel: endPointer,
      onLostPointerCapture: endPointer
    }
  }, [geometry, viewerGestures, zoom])

  const scale = geometry && view ? geometry.fitScale * view.zoom : 0
  return {
    setCanvas,
    handlers,
    scale,
    offset: geometry && view ? getPanZoomViewOffset(view, geometry.viewport, scale) : null
  }
}
