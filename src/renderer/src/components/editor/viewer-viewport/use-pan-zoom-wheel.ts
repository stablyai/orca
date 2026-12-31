import { useEffect, useState } from 'react'
import type React from 'react'
import { getPinchZoomFactor, getWheelDeltaPixels } from '@/lib/editor/view-state/image-viewer-zoom'
import {
  type PanZoomInsets,
  type PanZoomPoint,
  type PanZoomSize,
  type PanZoomView,
  containPanZoomView,
  getFittedPanZoomView,
  panView,
  zoomViewAt
} from '#shared/document-preview/pan-zoom-view'

export type PanZoomCursor = 'zoom-in' | 'zoom-out' | 'grab' | 'grabbing'

export type PanZoomViewport = {
  canvas: HTMLDivElement | null
  viewport: PanZoomSize | null
  setCanvas: (canvas: HTMLDivElement | null) => void
  canvasHandlers: Pick<
    React.HTMLAttributes<HTMLDivElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onLostPointerCapture'
  >
  /** What a click or drag would do here; null when it does nothing. */
  cursor: PanZoomCursor | null
  /** Rendered pixels per content unit; 1 is actual size. */
  scale: number
  /** Zoom relative to fit (1 is fitted, <1 zoomed out, >1 zoomed in). */
  zoom: number
  offset: PanZoomPoint | null
  isFitted: boolean
  canZoomIn: boolean
  canZoomOut: boolean
  zoomBy: (factor: number) => void
  fit: () => void
  showActualSize: () => void
}

export type PanZoomGeometry = {
  content: PanZoomSize
  viewport: PanZoomSize
  fitScale: number
  contain: boolean
  insets?: PanZoomInsets
}

/** Tracks whether Alt is held while a pan/zoom canvas is mounted, and clears on blur. */
export function usePanZoomAltHeld(active: boolean): [boolean, (held: boolean) => void] {
  const [altHeld, setAltHeld] = useState(false)
  useEffect(() => {
    if (!active) {
      return
    }
    const onKey = (event: KeyboardEvent): void => setAltHeld(event.altKey)
    const onBlur = (): void => setAltHeld(false)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [active])
  return [altHeld, setAltHeld]
}

/** Tracks the canvas element's client dimensions via ResizeObserver. */
export function usePanZoomViewportSize(canvas: HTMLDivElement | null): PanZoomSize | null {
  const [viewport, setViewport] = useState<PanZoomSize | null>(null)
  useEffect(() => {
    if (!canvas) {
      return
    }
    const observer = new ResizeObserver(() =>
      setViewport({ width: canvas.clientWidth, height: canvas.clientHeight })
    )
    // observe() delivers the initial size, so no synchronous measure is needed.
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [canvas])
  return viewport
}

// A pane resize can leave a contained view past the new edges.
export function settleView(view: PanZoomView, geometry: PanZoomGeometry): PanZoomView {
  return geometry.contain ? containPanZoomView(view, geometry) : view
}

export function fittedPanZoomView(geometry: PanZoomGeometry): PanZoomView {
  return settleView(getFittedPanZoomView(geometry.content), geometry)
}

export function panManualView(
  current: PanZoomView | null,
  delta: PanZoomPoint,
  geometry: PanZoomGeometry
): PanZoomView | null {
  const from = current ? settleView(current, geometry) : fittedPanZoomView(geometry)
  const next = panView(
    from,
    delta,
    geometry.fitScale * from.zoom,
    geometry.content,
    geometry.contain ? geometry.viewport : null,
    geometry.insets
  )
  if (
    current === null &&
    next.zoom === from.zoom &&
    next.center.x === from.center.x &&
    next.center.y === from.center.y
  ) {
    return null
  }
  return next
}

/** Wheel pans and pinch (Ctrl+wheel) zooms at the cursor; with `metaZooms`, ⌘+wheel zooms too. */
export function usePanZoomWheel(
  canvas: HTMLDivElement | null,
  geometry: PanZoomGeometry | null,
  setManualView: React.Dispatch<React.SetStateAction<PanZoomView | null>>,
  metaZooms = false,
  passWheelThrough = false
): void {
  useEffect(() => {
    if (!canvas || !geometry) {
      return
    }
    const onWheel = (event: WheelEvent): void => {
      // Pinch arrives as Ctrl+wheel.
      const zooms = event.ctrlKey || (metaZooms && event.metaKey)
      if (passWheelThrough && !zooms) {
        return
      }
      event.preventDefault()
      if (zooms) {
        if (event.deltaY === 0) {
          return
        }
        const rect = canvas.getBoundingClientRect()
        const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top }
        setManualView((current) => {
          const from = current ? settleView(current, geometry) : fittedPanZoomView(geometry)
          return zoomViewAt({
            ...geometry,
            view: from,
            nextZoom: from.zoom * getPinchZoomFactor(event.deltaY, event.deltaMode),
            anchor
          })
        })
        return
      }
      // Shift+wheel needs an axis swap on Windows/Linux; macOS already supplies horizontal deltas.
      const sideways = event.shiftKey && event.deltaX === 0
      const deltaX = getWheelDeltaPixels(event.deltaX, event.deltaMode)
      const deltaY = getWheelDeltaPixels(event.deltaY, event.deltaMode)
      const delta = sideways ? { x: -deltaY, y: 0 } : { x: -deltaX, y: -deltaY }
      setManualView((current) => panManualView(current, delta, geometry))
    }
    // Non-passive so pinch can cancel browser zoom.
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [canvas, geometry, metaZooms, passWheelThrough, setManualView])
}
