import { expect, it, vi } from 'vitest'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-wheel'
import { nativeChatFitOnlyPanZoom } from '../native-chat-media-viewport-keys'

it('an annotated video neither zooms nor takes canvas clicks, and still fits', () => {
  const zoomBy = vi.fn()
  const showActualSize = vi.fn()
  const fit = vi.fn()
  const onPointerUp = vi.fn()
  const full: PanZoomViewport = {
    canvas: null,
    setCanvas: () => {},
    canvasHandlers: { onPointerUp },
    cursor: 'zoom-in',
    scale: 1,
    zoom: 1,
    offset: { x: 0, y: 0 },
    isFitted: true,
    canZoomIn: true,
    canZoomOut: true,
    zoomBy,
    fit,
    showActualSize,
    content: { width: 640, height: 360 },
    viewport: { width: 800, height: 600 },
    fitScale: 1,
    contain: true
  }
  const still = nativeChatFitOnlyPanZoom(full)
  // A click that reaches the canvas while a frame is captured (no marks layer) can't zoom it.
  expect(still.canvasHandlers).toEqual({})
  expect(still.cursor).toBeNull()
  still.zoomBy(2)
  still.showActualSize()
  expect(zoomBy).not.toHaveBeenCalled()
  expect(showActualSize).not.toHaveBeenCalled()
  expect(still).toMatchObject({ canZoomIn: false, canZoomOut: false })
  still.fit()
  expect(fit).toHaveBeenCalledTimes(1)
})
