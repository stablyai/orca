import { useEffect, useRef } from 'react'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import {
  MEDIA_VIEWER_FIT_PADDING,
  MEDIA_VIEWER_PAN_INSETS
} from './native-chat-media-viewer-insets'

/** A picture smaller than this is enlarged to about 256px; one whose fitted short side is under
 *  72px (a very long page) starts at a readable size, from its top or left. */
const TINY = 240
const THIN = 72

function startScale(
  { width, height }: { width: number; height: number },
  viewport: { width: number; height: number },
  fitted: number
): number {
  const { top, bottom } = MEDIA_VIEWER_PAN_INSETS
  const roomX = (viewport.width - 2 * MEDIA_VIEWER_FIT_PADDING) / width
  const roomY = (viewport.height - top - bottom - 2 * MEDIA_VIEWER_FIT_PADDING) / height
  const longest = Math.max(width, height)
  if (longest < TINY) {
    return Math.min(8, 256 / longest, roomX, roomY)
  }
  if (Math.min(width, height) * fitted < THIN) {
    return Math.min(1, height > width ? roomX : 150 / height)
  }
  return fitted
}

/** Starts notes on a tiny or very long image at a size a spot can be pointed at. Fit still shows
 *  the whole of it. */
export function useNativeChatNotesStartZoom(
  annotatingImage: boolean,
  loaded: { size: { width: number; height: number } } | null,
  { canvas, viewport, scale, isFitted, zoomBy }: PanZoomViewport
): void {
  const started = useRef(false)
  const size = loaded?.size
  useEffect(() => {
    if (!annotatingImage) {
      started.current = false
      return
    }
    if (started.current || !size || !canvas || !viewport || scale <= 0) {
      return
    }
    started.current = true
    const target = startScale(size, viewport, scale)
    if (isFitted && target > scale * 1.01) {
      zoomBy(target / scale)
      const far = -1_000_000
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaX: far, deltaY: far, cancelable: true }))
    }
  }, [annotatingImage, canvas, isFitted, scale, size, viewport, zoomBy])
}
