import { expect, it } from 'vitest'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { nativeChatFitOnlyPanZoom } from '../native-chat-media-viewport-keys'

/** A viewport whose zoom really changes, so what fit-only does is read from where it ends up. */
function viewport(): { full: PanZoomViewport; zoom: () => number; set: (zoom: number) => void } {
  let zoom = 1
  const full: PanZoomViewport = {
    canvas: null,
    viewport: null,
    setCanvas: () => {},
    canvasHandlers: {
      onPointerUp: () => {
        zoom *= 2
      }
    },
    cursor: 'zoom-in',
    scale: 1,
    zoom: 1,
    offset: { x: 0, y: 0 },
    isFitted: true,
    canZoomIn: true,
    canZoomOut: true,
    zoomBy: (factor) => {
      zoom *= factor
    },
    fit: () => {
      zoom = 1
    },
    showActualSize: () => {
      zoom = 4
    },
    cancelGesture: () => {}
  }
  return {
    full,
    zoom: () => zoom,
    set: (next) => {
      zoom = next
    }
  }
}

it('an annotated video neither zooms nor takes canvas clicks, and still fits', () => {
  const { full, zoom, set } = viewport()
  const still = nativeChatFitOnlyPanZoom(full)
  // A click that reaches the canvas while a frame is captured (no marks layer) can't zoom it.
  expect(still.canvasHandlers).toEqual({})
  expect(still.cursor).toBeNull()
  expect(still).toMatchObject({ canZoomIn: false, canZoomOut: false })
  still.zoomBy(2)
  still.showActualSize()
  expect(zoom()).toBe(1)
  // Zoomed before annotating began: fitting still brings the whole frame back.
  set(3)
  still.fit()
  expect(zoom()).toBe(1)
})
