import { useEffect, useState } from 'react'
import type React from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { getPinchZoomFactor, getWheelDeltaPixels } from './image-viewer-zoom'
import {
  type PanZoomInsets,
  type PanZoomPoint,
  type PanZoomSize,
  type PanZoomView,
  containPanZoomView,
  getFittedPanZoomView,
  panView,
  zoomViewAt
} from '../../../../../shared/document-preview/pan-zoom-view'

export type PanZoomCursor = 'zoom-in' | 'zoom-out' | 'grab' | 'grabbing'

export type PanZoomViewport = {
  canvas: HTMLDivElement | null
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
  /** Drops the press in progress so its release neither pans nor zooms, e.g. once it opened a menu. */
  cancelGesture: () => void
}

export type PanZoomGeometry = {
  content: PanZoomSize
  viewport: PanZoomSize
  fitScale: number
  contain: boolean
  insets?: PanZoomInsets
}

/** Control+left-click opens the context menu on macOS and must not start a canvas zoom gesture. */
export function isMacControlClick(event: { ctrlKey: boolean }): boolean {
  return event.ctrlKey && getShortcutPlatform() === 'darwin'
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

/** Wheel pans and pinch (Ctrl+wheel) zooms at the cursor; with `metaZooms`, ⌘+wheel zooms too. */
export function usePanZoomWheel(
  canvas: HTMLDivElement | null,
  geometry: PanZoomGeometry | null,
  setManualView: React.Dispatch<React.SetStateAction<PanZoomView | null>>,
  metaZooms = false
): void {
  useEffect(() => {
    if (!canvas || !geometry) {
      return
    }
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const fitted = fittedPanZoomView(geometry)
      // Pinch arrives as Ctrl+wheel.
      if (event.ctrlKey || (metaZooms && event.metaKey)) {
        const rect = canvas.getBoundingClientRect()
        const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top }
        setManualView((current) => {
          const from = current ? settleView(current, geometry) : fitted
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
      setManualView((current) => {
        const from = current ? settleView(current, geometry) : fitted
        return panView(
          from,
          delta,
          geometry.fitScale * from.zoom,
          geometry.content,
          geometry.contain ? geometry.viewport : null,
          geometry.insets
        )
      })
    }
    // Non-passive so pinch can cancel browser zoom.
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [canvas, geometry, metaZooms, setManualView])
}
