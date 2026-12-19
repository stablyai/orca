import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { getPinchZoomFactor } from '../../../editor/viewer-viewport/image-viewer-zoom'
import { clampArtifactZoom } from '../../../artifacts/artifact-zoom'
import { createWheelZoomOwner, type WheelZoomOwner } from '@/app-shell/chrome/wheel-zoom-owners'

type Point = { x: number; y: number }

/** The page offset that puts `focus` (unscaled page coordinates) at the viewport center, kept inside the page. */
function offsetFor(focus: Point | null, zoom: number, width: number, height: number): Point {
  if (zoom <= 1) {
    return { x: 0, y: 0 }
  }
  const center = focus ?? { x: width / 2, y: height / 2 }
  return {
    x: Math.min(0, Math.max(width - width * zoom, width / 2 - center.x * zoom)),
    y: Math.min(0, Math.max(height - height * zoom, height / 2 - center.y * zoom))
  }
}

function focusFor(offset: Point, zoom: number, width: number, height: number): Point {
  return { x: (width / 2 - offset.x) / zoom, y: (height / 2 - offset.y) / zoom }
}

const SECONDARY_BUTTON = 2
const SECONDARY_BUTTONS_MASK = 2

/** Pan and zoom a page inside a fixed box: right-button drag pans, Ctrl+wheel or pinch zooms at the pointer. */
export function useNativeChatVisualPanZoom({
  zoom,
  onZoomChange,
  height
}: {
  zoom: number
  onZoomChange?: (zoom: number) => void
  height: number
}): {
  viewportRef: RefObject<HTMLDivElement | null>
  overlayRef: RefObject<HTMLDivElement | null>
  offset: Point
  dragging: boolean
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
  onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void
  onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => void
  /** Ctrl+wheel or pinch reported from inside the frame, at an unscaled point in the frame's box. */
  zoomAtFramePoint: (deltaY: number, deltaMode: number, point: Point) => void
} {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const wheelOwnerRef = useRef<WheelZoomOwner | null>(null)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  // Stored as a page point so button zooms keep the same spot centered without adjusting state.
  const [focus, setFocus] = useState<Point | null>(null)
  const [dragState, setDragging] = useState(false)
  const overlayActive = zoom > 1
  const dragging = dragState && overlayActive
  const offset = offsetFor(focus, zoom, width, height)
  const dragRef = useRef<{ pointerId: number; start: Point; last: Point; offset: Point } | null>(
    null
  )
  const latestRef = useRef({ zoom, offset, width, height, onZoomChange })
  useLayoutEffect(() => {
    latestRef.current = { zoom, offset, width, height, onZoomChange }
  })

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) {
      return
    }
    const observer = new ResizeObserver(() => setWidth(viewport.clientWidth))
    observer.observe(viewport)
    // App wheel-zoom commands yield to this visual under the pointer; frame zoom requests need it there.
    const owner = createWheelZoomOwner()
    wheelOwnerRef.current = owner
    // The pointer may already be inside before these listeners exist.
    if (viewport.matches(':hover')) {
      owner.enter()
    }
    viewport.addEventListener('pointerenter', owner.enter)
    viewport.addEventListener('pointerleave', owner.leave)
    return () => {
      observer.disconnect()
      viewport.removeEventListener('pointerenter', owner.enter)
      viewport.removeEventListener('pointerleave', owner.leave)
      owner.dispose()
      wheelOwnerRef.current = null
    }
  }, [])

  // Zoom keeping `page` (unscaled page coordinates) under the same viewport point. Stable: reads only refs.
  const zoomAtPagePoint = useCallback((deltaY: number, deltaMode: number, page: Point): void => {
    const latest = latestRef.current
    const next = clampArtifactZoom(latest.zoom * getPinchZoomFactor(deltaY, deltaMode), latest.zoom)
    const anchor = {
      x: latest.offset.x + page.x * latest.zoom,
      y: latest.offset.y + page.y * latest.zoom
    }
    const nextOffset = { x: anchor.x - page.x * next, y: anchor.y - page.y * next }
    const nextFocus = focusFor(nextOffset, next, latest.width, latest.height)
    // Rebase an active drag so its next move starts from the zoomed offset, not the old one.
    const drag = dragRef.current
    if (drag) {
      drag.start = drag.last
      drag.offset = offsetFor(nextFocus, next, latest.width, latest.height)
    }
    setFocus(nextFocus)
    latest.onZoomChange?.(next)
  }, [])

  // Non-passive so Ctrl+wheel zooms the visual instead of the whole window.
  useEffect(() => {
    const overlay = overlayRef.current
    if (!overlay || !overlayActive) {
      return
    }
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) {
        return
      }
      event.preventDefault()
      const latest = latestRef.current
      const rect = overlay.getBoundingClientRect()
      const page = {
        x: (event.clientX - rect.left - latest.offset.x) / latest.zoom,
        y: (event.clientY - rect.top - latest.offset.y) / latest.zoom
      }
      zoomAtPagePoint(event.deltaY, event.deltaMode, page)
    }
    overlay.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      overlay.removeEventListener('wheel', onWheel)
      // The overlay that owns the release handler is gone; drop any drag it started.
      dragRef.current = null
      setDragging(false)
    }
  }, [overlayActive, zoomAtPagePoint])

  // A visual's scripts can post zoom requests at will; honor them only under the real pointer.
  // During a drag the overlay gets the real wheel, so a frame request must not disturb the pan.
  const zoomAtFramePoint = useCallback(
    (deltaY: number, deltaMode: number, point: Point): void => {
      if (!wheelOwnerRef.current?.hovered() || dragRef.current) {
        return
      }
      // Frame coordinates ignore the host transform, so they already are page points.
      // Untrusted: clamp, since finite but unbounded values would poison the transform.
      const { width: pageWidth, height: pageHeight } = latestRef.current
      zoomAtPagePoint(deltaY, deltaMode, {
        x: Math.min(pageWidth, Math.max(0, point.x)),
        y: Math.min(pageHeight, Math.max(0, point.y))
      })
    },
    [zoomAtPagePoint]
  )

  return {
    viewportRef,
    overlayRef,
    offset,
    dragging,
    zoomAtFramePoint,
    onPointerDown: (event) => {
      if (event.button !== SECONDARY_BUTTON) {
        return
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      const start = { x: event.clientX, y: event.clientY }
      dragRef.current = { pointerId: event.pointerId, start, last: start, offset }
      setDragging(true)
    },
    onPointerMove: (event) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) {
        return
      }
      // A release we never saw (window blur, unmount) must not keep panning on hover.
      if ((event.buttons & SECONDARY_BUTTONS_MASK) === 0) {
        dragRef.current = null
        setDragging(false)
        return
      }
      // Pointer capture suppresses boundary events, so track presence for wheel ownership by hand.
      const rect = event.currentTarget.getBoundingClientRect()
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      if (inside) {
        wheelOwnerRef.current?.enter()
      } else {
        wheelOwnerRef.current?.leave()
      }
      drag.last = { x: event.clientX, y: event.clientY }
      const moved = {
        x: drag.offset.x + event.clientX - drag.start.x,
        y: drag.offset.y + event.clientY - drag.start.y
      }
      const clamped = offsetFor(focusFor(moved, zoom, width, height), zoom, width, height)
      setFocus(focusFor(clamped, zoom, width, height))
    },
    onPointerUp: (event) => {
      if (dragRef.current?.pointerId === event.pointerId) {
        dragRef.current = null
        setDragging(false)
      }
    }
  }
}
