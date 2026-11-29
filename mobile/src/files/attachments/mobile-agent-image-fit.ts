import {
  AGENT_IMAGE_MAX_BYTES,
  AGENT_IMAGE_MAX_LONG_EDGE,
  CLIPBOARD_IMAGE_MAX_PIXELS,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR,
  clipboardImageSizeWithinEdge,
  encodeClipboardImageWithinLimit,
  type ClipboardImageDimensions
} from '../../../../src/shared/clipboard/clipboard-image'
import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  base64DecodedByteLength
} from '../../../../src/shared/agent-session/agent-session-attachments'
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

/** Fit one long-image tile inside both the edge and byte budget, cropping only that slice. */
async function encodeTileBase64(image: HTMLImageElement, tile: LongImageTile): Promise<string> {
  if (tile.width * tile.height > CLIPBOARD_IMAGE_MAX_PIXELS) {
    throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
  }
  const size = clipboardImageSizeWithinEdge(tile, AGENT_IMAGE_MAX_LONG_EDGE)
  return encodeClipboardImageWithinLimit(
    size,
    (target) => {
      if (!longImageTileIsLegible(target)) {
        throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
      }
      return drawJpegBase64(image, target, tile)
    },
    base64DecodedByteLength,
    AGENT_IMAGE_MAX_BYTES
  )
}

/**
 * Shrink a photo to what agents accept; small images in formats they read pass through unchanged.
 * A tall screenshot is cut into overlapping, readable tiles instead of being scaled down until its
 * width collapses (#52258), and comes back in source order.
 */
async function fitSources(
  data: string,
  mimeHint: string | undefined,
  mode: 'split' | 'whole' | 'rejectTall',
  maxImages = AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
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
  const whole = { x: 0, y: 0, ...source }
  const tiles = mode === 'whole' ? [whole] : longImageTiles(source, AGENT_IMAGE_MAX_LONG_EDGE)
  // One tile is the old path exactly; several mean the width survived instead of collapsing.
  if (tiles.length === 1) {
    return [
      await encodeClipboardImageWithinLimit(
        size,
        (target) => drawJpegBase64(image, target, whole),
        base64DecodedByteLength,
        AGENT_IMAGE_MAX_BYTES
      )
    ]
  }
  if (mode === 'rejectTall') {
    throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
  }
  if (tiles.length > maxImages) {
    throw new MobileImageCountError()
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

export class MobileImageCountError extends Error {}

export function fitMobileAgentImageBase64Sources(
  data: string,
  mimeHint?: string
): Promise<string[]> {
  return fitSources(data, mimeHint, 'split')
}

/** One picked photo may become several tiles, so callers get them in source order. */
export async function fitMobileAgentImages(
  image: PickedMobileImage,
  maxImages = AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
): Promise<PickedMobileImage[]> {
  if (image.fileName !== undefined) {
    return [image]
  }
  const sources = await fitSources(image.base64, image.mime, 'split', maxImages)
  return sources.map((base64, index) => ({
    ...image,
    base64,
    // Only the first tile keeps the picked preview; the rest are the same image, cut lower down.
    ...(index === 0 ? {} : { uri: undefined })
  }))
}

/** A single terminal paste always includes the whole image. */
export async function fitMobileAgentImageBase64(data: string, mimeHint?: string): Promise<string> {
  const [whole] = await fitSources(data, mimeHint, 'whole')
  return whole
}

/** Terminal photo picks have one destination; a bot draft can instead decline an unreadable single image. */
async function fitSinglePick(
  image: PickedMobileImage,
  mode: 'whole' | 'rejectTall'
): Promise<PickedMobileImage> {
  if (image.fileName !== undefined) {
    return image
  }
  const [base64] = await fitSources(image.base64, image.mime, mode)
  return { ...image, base64 }
}

export function fitMobileAgentImage(image: PickedMobileImage): Promise<PickedMobileImage> {
  return fitSinglePick(image, 'whole')
}

/** One bot-draft chip represents one complete photo. Decline a screenshot that needs multiple tiles. */
export function fitMobileBotDraftImage(image: PickedMobileImage): Promise<PickedMobileImage> {
  return fitSinglePick(image, 'rejectTall')
}
