import { clipboardImageSizeWithinEdge } from '../../../../src/shared/clipboard/clipboard-image'
import type { LongImageTile } from '../../../../src/shared/clipboard/long-image-tiles'

const THUMBNAIL_MAX_EDGE = 160
const THUMBNAIL_JPEG_QUALITY = 0.7

/**
 * A ~10 KiB JPEG of a decoded image's region for a composer chip, so the draft never holds a
 * full-size data URI. Empty when the canvas can't draw it; the chip then shows an icon.
 */
export function drawAgentImageThumbnail(image: HTMLImageElement, region: LongImageTile): string {
  const canvas = document.createElement('canvas')
  try {
    const size = clipboardImageSizeWithinEdge(region, THUMBNAIL_MAX_EDGE)
    canvas.width = size.width
    canvas.height = size.height
    const context = canvas.getContext('2d')
    if (!context) {
      return ''
    }
    // JPEG has no alpha: a transparent screenshot keeps a white ground instead of turning black.
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, size.width, size.height)
    const { x, y, width, height } = region
    context.drawImage(image, x, y, width, height, 0, 0, size.width, size.height)
    const uri = canvas.toDataURL('image/jpeg', THUMBNAIL_JPEG_QUALITY)
    return uri.startsWith('data:image/') ? uri : ''
  } catch {
    return ''
  } finally {
    // Release the backing store now rather than at the next GC.
    canvas.width = 0
    canvas.height = 0
  }
}
