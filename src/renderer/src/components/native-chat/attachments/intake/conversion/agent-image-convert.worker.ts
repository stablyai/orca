// Decodes a HEIC/HEIF or TIFF and re-encodes it as a JPEG agents read, off the window's thread.
import UTIF from 'utif2'
import {
  AGENT_IMAGE_MAX_BYTES,
  AGENT_IMAGE_MAX_LONG_EDGE,
  clipboardImageSizeWithinEdge,
  encodeClipboardImageWithinLimit
} from '../../../../../../../shared/clipboard/clipboard-image'
import { detectImageFileExtension } from '../../../../../../../shared/file-content/image-file-signature'
import {
  heicImageProperties,
  isoMediaBoxesComplete,
  tiffFirstPage
} from '../../../../../../../shared/file-content/agent-image-container-structure'
import type {
  AgentImageConvertRequest,
  AgentImageConvertResponse
} from './agent-image-convert-protocol'

// A 48-megapixel phone photo decodes; past this a full-size canvas would not fit in memory.
const DECODE_MAX_PIXELS = 64_000_000

// What utif2 decodes for scans and exports: none, CCITT, LZW, JPEG, Deflate, PackBits. It writes
// black pixels for anything else rather than failing.
const UTIF_COMPRESSIONS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 32773, 32946])

class Refused extends Error {
  constructor(readonly reason: 'pages' | 'failed') {
    super(reason)
  }
}

function context(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('Canvas is unavailable')
  }
  return context
}

function assertPixels(width: number, height: number): void {
  if (!(width > 0 && height > 0) || width * height > DECODE_MAX_PIXELS) {
    throw new Error('Image is empty or too large')
  }
}

/** The whole image, in sRGB, on a canvas of its own size. */
async function decode(bytes: ArrayBuffer): Promise<OffscreenCanvas> {
  const view = new DataView(bytes)
  const kind = detectImageFileExtension(new Uint8Array(bytes, 0, Math.min(16, bytes.byteLength)))
  if (kind === 'heic' || kind === 'heif') {
    const properties = isoMediaBoxesComplete(view) ? heicImageProperties(view) : null
    if (!properties || properties.pixels > DECODE_MAX_PIXELS) {
      throw new Error('HEIC file is truncated or too large')
    }
    // The CSP build: it needs no eval. Loaded only when a HEIC arrives (about 3 MB of libheif).
    const { heicTo } = await import('heic-to/csp')
    const bitmap = await heicTo({ blob: new Blob([bytes]), type: 'bitmap' })
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const surface = context(canvas)
    surface.drawImage(bitmap, 0, 0)
    bitmap.close()
    // heic-to hands back Display P3 values as if sRGB; relabel them so the canvas converts them.
    if (properties.displayP3) {
      const raw = surface.getImageData(0, 0, canvas.width, canvas.height)
      surface.putImageData(
        new ImageData(raw.data, canvas.width, canvas.height, { colorSpace: 'display-p3' }),
        0,
        0
      )
    }
    return canvas
  }
  if (kind === 'tiff') {
    const first = tiffFirstPage(view)
    if (!first || !UTIF_COMPRESSIONS.has(first.compression)) {
      throw new Error('TIFF is damaged or uses a compression this decoder lacks')
    }
    if (first.severalPages) {
      throw new Refused('pages')
    }
    const [page] = UTIF.decode(bytes)
    const width = Number(page?.t256?.[0])
    const height = Number(page?.t257?.[0])
    assertPixels(width, height)
    UTIF.decodeImage(bytes, page)
    const rgba = UTIF.toRGBA8(page)
    if (rgba.length < width * height * 4) {
      throw new Error('TIFF image data is incomplete')
    }
    const canvas = new OffscreenCanvas(width, height)
    context(canvas).putImageData(
      new ImageData(
        new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, width * height * 4),
        width,
        height
      ),
      0,
      0
    )
    return canvas
  }
  throw new Error('Not a HEIC, HEIF or TIFF image')
}

async function convert(bytes: ArrayBuffer): Promise<ArrayBuffer> {
  const image = await decode(bytes)
  assertPixels(image.width, image.height)
  const fitted = clipboardImageSizeWithinEdge(image, AGENT_IMAGE_MAX_LONG_EDGE)
  const jpeg = await encodeClipboardImageWithinLimit(
    fitted,
    (size) => {
      const canvas = new OffscreenCanvas(size.width, size.height)
      const surface = context(canvas)
      // JPEG has no alpha: transparent pixels land on white, not black.
      surface.fillStyle = '#ffffff'
      surface.fillRect(0, 0, size.width, size.height)
      surface.imageSmoothingQuality = 'high'
      surface.drawImage(image, 0, 0, size.width, size.height)
      return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
    },
    (blob) => blob.size,
    AGENT_IMAGE_MAX_BYTES
  )
  return jpeg.arrayBuffer()
}

self.onmessage = (event: MessageEvent<AgentImageConvertRequest>): void => {
  const { id, bytes } = event.data
  convert(bytes).then(
    (jpeg) => {
      const response: AgentImageConvertResponse = { id, ok: true, jpeg }
      self.postMessage(response, { transfer: [jpeg] })
    },
    (error: unknown) => {
      const response: AgentImageConvertResponse = {
        id,
        ok: false,
        reason: error instanceof Refused ? error.reason : 'failed',
        error: error instanceof Error ? error.message : String(error)
      }
      self.postMessage(response)
    }
  )
}
