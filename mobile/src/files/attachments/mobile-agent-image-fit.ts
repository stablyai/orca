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
import {
  detectImageFileExtension,
  detectImageFileSignature
} from '../../../../src/shared/file-content/image-file-signature'
import { tiffFirstPage } from '../../../../src/shared/file-content/agent-image-container-structure'
import {
  longImageTileCount,
  longImageTileIsLegible,
  longImageTiles,
  type LongImageTile
} from '../../../../src/shared/clipboard/long-image-tiles'
import { decodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import type {
  PickedMobileFile,
  PickedMobileImage
} from '../../platform/media-picking/media-picker-contract'
import { isAgentConvertibleImagePath } from '../../../../src/shared/native-chat/input/composer/agent-inline-image-types'
import { drawAgentImageThumbnail } from './mobile-agent-image-thumbnail'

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
  try {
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
  } finally {
    // Release the WebView canvas backing store immediately between tiles.
    canvas.width = 0
    canvas.height = 0
  }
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

type FittedSource = {
  readonly base64: string
  readonly mime?: string
  readonly thumbnailUri?: string
}

/**
 * Shrink a photo to what agents accept; small images in formats they read pass through unchanged.
 * A tall screenshot is cut into overlapping, readable tiles instead of being scaled down until its
 * width collapses (#52258), and comes back in source order.
 */
async function fitSources(
  data: string,
  mimeHint: string | undefined,
  mode: 'split' | 'whole',
  maxImages = AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  canContinue?: () => boolean,
  includeThumbnail = false
): Promise<FittedSource[]> {
  if (canContinue?.() === false) {
    return []
  }
  if (mode === 'split' && maxImages < 1) {
    throw new MobileImageCountError()
  }
  const base64 = data.replace(DATA_URL_PREFIX_RE, '')
  const signature = detectImageFileSignature(
    decodeBase64Bytes(base64.slice(0, SIGNATURE_BASE64_CHARS))
  )
  const image = new Image()
  image.src = `data:${signature?.mimeType ?? mimeHint ?? 'image/png'};base64,${base64}`
  try {
    try {
      await image.decode()
    } catch (error) {
      if (canContinue?.() === false) {
        return []
      }
      // A format agents read uploads as picked; anything else would reach them as an unreadable .png.
      if (signature !== null) {
        return [{ base64, mime: signature.mimeType }]
      }
      throw error
    }
    if (canContinue?.() === false) {
      return []
    }
    const source = { width: image.naturalWidth, height: image.naturalHeight }
    const whole = { x: 0, y: 0, ...source }
    // Drawn from the image already decoded here, tile by tile, so a chip never needs a second decode.
    const thumbnail = (region: LongImageTile) =>
      includeThumbnail ? { thumbnailUri: drawAgentImageThumbnail(image, region) } : {}
    const size = clipboardImageSizeWithinEdge(source, AGENT_IMAGE_MAX_LONG_EDGE)
    const unchanged = size.width === source.width && size.height === source.height
    if (
      unchanged &&
      signature !== null &&
      base64DecodedByteLength(base64) <= AGENT_IMAGE_MAX_BYTES
    ) {
      return [{ base64, mime: signature.mimeType, ...thumbnail(whole) }]
    }
    const tileCount = mode === 'whole' ? 1 : longImageTileCount(source, AGENT_IMAGE_MAX_LONG_EDGE)
    if (tileCount === 0) {
      throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
    }
    if (tileCount > 1) {
      if (tileCount > maxImages) {
        throw new MobileImageCountError()
      }
      if (!longImageTileIsLegible(source)) {
        throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
      }
    }
    const tiles = mode === 'whole' ? [whole] : longImageTiles(source, AGENT_IMAGE_MAX_LONG_EDGE)
    if (tiles.length === 0) {
      throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
    }
    // One tile is the old path exactly; several mean the width survived instead of collapsing.
    if (tiles.length === 1) {
      return [
        {
          base64: await encodeClipboardImageWithinLimit(
            size,
            (target) => drawJpegBase64(image, target, whole),
            base64DecodedByteLength,
            AGENT_IMAGE_MAX_BYTES
          ),
          mime: 'image/jpeg',
          ...thumbnail(whole)
        }
      ]
    }
    const encoded: FittedSource[] = []
    for (let index = 0; index < tiles.length; index += 1) {
      if (index > 0) {
        // Yield to the task queue so input and draft cancellation run between tile encodes.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0)
        })
      }
      if (canContinue?.() === false) {
        return []
      }
      const tile = tiles[index]!
      encoded.push({
        base64: await encodeTileBase64(image, tile),
        mime: 'image/jpeg',
        ...thumbnail(tile)
      })
    }
    return encoded
  } finally {
    image.src = ''
  }
}

export class MobileImageCountError extends Error {}

export async function fitMobileAgentImageBase64Sources(
  data: string,
  mimeHint?: string
): Promise<string[]> {
  return (await fitSources(data, mimeHint, 'split')).map(({ base64 }) => base64)
}

/** One picked photo may become several tiles, so callers get them in source order. */
export async function fitMobileAgentImages(
  image: PickedMobileImage,
  maxImages = AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  canContinue?: () => boolean,
  /** Only a composer chip shows a thumbnail; other callers skip the canvas work. */
  options?: { readonly includeThumbnail?: boolean }
): Promise<PickedMobileImage[]> {
  if (canContinue?.() === false) {
    return []
  }
  if (image.fileName !== undefined) {
    if (maxImages < 1) {
      throw new MobileImageCountError()
    }
    return [image]
  }
  const sources = await fitSources(
    image.base64,
    image.mime,
    'split',
    maxImages,
    canContinue,
    options?.includeThumbnail
  )
  const tiled = sources.length > 1
  return sources.map(({ base64, mime, thumbnailUri }) => ({
    ...image,
    base64,
    ...(mime !== undefined ? { mime } : {}),
    ...(thumbnailUri !== undefined ? { thumbnailUri } : {}),
    // Each tile is a cropped slice, so none of them should preview the uncut original URI.
    ...(tiled ? { uri: undefined } : {})
  }))
}

/** A single terminal paste always includes the whole image. */
export async function fitMobileAgentImageBase64(data: string, mimeHint?: string): Promise<string> {
  const [whole] = await fitSources(data, mimeHint, 'whole')
  return whole.base64
}

/** Files-app picks that aren't images carry a fileName and upload as-is. */
export async function fitMobileAgentImage(image: PickedMobileImage): Promise<PickedMobileImage> {
  if (image.fileName !== undefined) {
    return image
  }
  const [whole] = await fitSources(image.base64, image.mime, 'whole')
  return {
    ...image,
    base64: whole.base64,
    ...(whole.mime !== undefined ? { mime: whole.mime } : {})
  }
}

/** A HEIC/HEIF/TIFF picked from Files becomes a JPEG when this WebView decodes it; otherwise it goes as picked. */
export async function agentReadablePickedFile(file: PickedMobileFile): Promise<PickedMobileFile> {
  if (!isAgentConvertibleImagePath(file.name)) {
    return file
  }
  // One JPEG would drop a scan's later pages, so such a TIFF goes as picked. Its directory can sit at
  // the end of the file, so only a TIFF is read whole.
  const signature = decodeBase64Bytes(file.base64.slice(0, SIGNATURE_BASE64_CHARS))
  const bytes =
    detectImageFileExtension(signature) === 'tiff' ? decodeBase64Bytes(file.base64) : null
  const view = bytes && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view && tiffFirstPage(view)?.severalPages !== false) {
    return file
  }
  try {
    const base64 = await fitMobileAgentImageBase64(file.base64, file.mime)
    return {
      name: `${file.name.replace(/\.[^.]+$/, '')}.jpg`,
      mime: 'image/jpeg',
      byteLength: base64DecodedByteLength(base64),
      base64
    }
  } catch {
    return file
  }
}
