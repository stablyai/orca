import {
  AGENT_IMAGE_MAX_BYTES,
  AGENT_IMAGE_MAX_LONG_EDGE,
  CLIPBOARD_IMAGE_MAX_PIXELS,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR,
  clipboardImageSizeWithinEdge,
  encodeClipboardImageWithinLimit,
  type ClipboardImageDimensions
} from '../../../../src/shared/clipboard/clipboard-image'
import { base64DecodedByteLength } from '../../../../src/shared/agent-session/agent-session-attachments'
import { detectImageFileSignature } from '../../../../src/shared/file-content/image-file-signature'
import {
  longImageTileIsLegible,
  longImageTiles,
  type LongImageTile
} from '../../../../src/shared/clipboard/long-image-tiles'
import { decodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import type { PickedMobileImage } from '../../platform/media-picking/media-picker-contract'

// Page-only: decodes and re-encodes through the WebView's canvas.

const DATA_URL_PREFIX_RE = /^data:image\/[a-z0-9.+-]+;base64,/i
const SIGNATURE_BASE64_CHARS = 16
const JPEG_QUALITY = 0.85

function drawJpegBase64(
  image: HTMLImageElement,
  size: ClipboardImageDimensions,
  source: LongImageTile
): string {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')
  if (context === null) {
    throw new Error('Failed to encode image')
  }
  // JPEG has no alpha, so transparent pixels would otherwise turn black.
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, size.width, size.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(
    image,
    source.x,
    source.y,
    source.width,
    source.height,
    0,
    0,
    size.width,
    size.height
  )
  const encoded = canvas.toDataURL('image/jpeg', JPEG_QUALITY).replace(DATA_URL_PREFIX_RE, '')
  if (encoded.length === 0) {
    throw new Error('Failed to encode image')
  }
  return encoded
}

/** The whole image as one tile: the path every non-tall image keeps. */
function wholeImageTile(size: ClipboardImageDimensions): LongImageTile {
  return { x: 0, y: 0, ...size }
}

function encodeJpegBase64(image: HTMLImageElement, size: ClipboardImageDimensions): string {
  return drawJpegBase64(image, size, wholeImageTile(size))
}

/** Fit one long-image tile inside both the edge and byte budget, cropping only that slice. */
async function encodeTileBase64(image: HTMLImageElement, tile: LongImageTile): Promise<string> {
  if (tile.width * tile.height > CLIPBOARD_IMAGE_MAX_PIXELS) {
    throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
  }
  const size = clipboardImageSizeWithinEdge(tile, AGENT_IMAGE_MAX_LONG_EDGE)
  return encodeClipboardImageWithinLimit(
    size,
    (target) => drawJpegBase64(image, target, tile),
    base64DecodedByteLength,
    AGENT_IMAGE_MAX_BYTES
  )
}

/**
 * Shrink a photo to what agents accept; small images in formats they read pass through unchanged.
 * A tall screenshot is cut into overlapping, readable tiles instead of being scaled down until its
 * width collapses (#52258), and comes back in source order.
 */
export async function fitMobileAgentImageBase64Sources(
  data: string,
  mimeHint?: string
): Promise<string[]> {
  const base64 = data.replace(DATA_URL_PREFIX_RE, '')
  const signature = detectImageFileSignature(
    decodeBase64Bytes(base64.slice(0, SIGNATURE_BASE64_CHARS))
  )
  const image = new Image()
  image.src = `data:${signature?.mimeType ?? mimeHint ?? 'image/png'};base64,${base64}`
  try {
    await image.decode()
  } catch (error) {
    // A format agents read uploads as picked; anything else would reach them as an unreadable .png.
    if (signature !== null) {
      return [base64]
    }
    throw error
  }
  const source = { width: image.naturalWidth, height: image.naturalHeight }
  const size = clipboardImageSizeWithinEdge(source, AGENT_IMAGE_MAX_LONG_EDGE)
  const unchanged = size.width === source.width && size.height === source.height
  if (unchanged && signature !== null && base64DecodedByteLength(base64) <= AGENT_IMAGE_MAX_BYTES) {
    return [base64]
  }
  const tiles = longImageTiles(source, AGENT_IMAGE_MAX_LONG_EDGE)
  // One tile is the old path exactly; several mean the width survived instead of collapsing.
  if (tiles.length === 1) {
    return [
      await encodeClipboardImageWithinLimit(
        size,
        (target) => encodeJpegBase64(image, target),
        base64DecodedByteLength,
        AGENT_IMAGE_MAX_BYTES
      )
    ]
  }
  if (!tiles.every(longImageTileIsLegible)) {
    throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
  }
  const encoded: string[] = []
  for (const tile of tiles) {
    encoded.push(await encodeTileBase64(image, tile))
  }
  return encoded
}

/** One picked photo may become several tiles, so callers get them in source order. */
export async function fitMobileAgentImages(image: PickedMobileImage): Promise<PickedMobileImage[]> {
  if (image.fileName !== undefined) {
    return [image]
  }
  const sources = await fitMobileAgentImageBase64Sources(image.base64, image.mime)
  return sources.map((base64, index) => ({
    ...image,
    base64,
    // Only the first tile keeps the picked preview; the rest are the same image, cut lower down.
    ...(index === 0 ? {} : { uri: undefined })
  }))
}

/** Older callers expect one image; a tall screenshot keeps its first tile so nothing is dropped silently. */
export async function fitMobileAgentImageBase64(data: string, mimeHint?: string): Promise<string> {
  const [first] = await fitMobileAgentImageBase64Sources(data, mimeHint)
  return first
}

/** A pick from a photo library: plain shrink, or tiles when the image is a tall screenshot. */
export async function fitMobileAgentImage(image: PickedMobileImage): Promise<PickedMobileImage> {
  const [first] = await fitMobileAgentImages(image)
  return first
}
