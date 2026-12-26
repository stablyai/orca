import UTIF, { type IFD } from 'utif2'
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
import { errorMessage } from '../../../../../../../shared/errors/error-message'

// A 48-megapixel phone photo decodes; past this a full-size canvas would not fit in memory.
const DECODE_MAX_PIXELS = 64_000_000

// What utif2 decodes for scans and exports: none, CCITT, LZW, JPEG, Deflate, PackBits. It writes
// black pixels for anything else rather than failing.
const UTIF_COMPRESSIONS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 32773, 32946])

/** `pages`: a multi-page TIFF, which one JPEG can't carry. */
export type AgentImageConvertResponse =
  | { ok: true; jpeg: ArrayBuffer }
  | { ok: false; reason: 'pages' | 'failed'; error: string }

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

function firstTagValue(tag: IFD[string] | undefined): string | number | undefined {
  return typeof tag === 'number' ? undefined : tag?.[0]
}

// TIFF Orientation (tag 274) values 2-8 as canvas transforms of the stored w x h pixels.
const ORIENTATION_TRANSFORMS: Record<number, (w: number, h: number) => DOMMatrix2DInit> = {
  2: (w) => ({ a: -1, b: 0, c: 0, d: 1, e: w, f: 0 }),
  3: (w, h) => ({ a: -1, b: 0, c: 0, d: -1, e: w, f: h }),
  4: (_w, h) => ({ a: 1, b: 0, c: 0, d: -1, e: 0, f: h }),
  5: () => ({ a: 0, b: 1, c: 1, d: 0, e: 0, f: 0 }),
  6: (_w, h) => ({ a: 0, b: 1, c: -1, d: 0, e: h, f: 0 }),
  7: (w, h) => ({ a: 0, b: -1, c: -1, d: 0, e: h, f: w }),
  8: (w) => ({ a: 0, b: -1, c: 1, d: 0, e: 0, f: w })
}

// HEIC needs none of this: libheif already applies the container's rotation and mirroring.
function upright(stored: OffscreenCanvas, orientation: number): OffscreenCanvas {
  const transform = ORIENTATION_TRANSFORMS[orientation]
  if (!transform) {
    return stored
  }
  const { width, height } = stored
  const swaps = orientation >= 5
  const canvas = new OffscreenCanvas(swaps ? height : width, swaps ? width : height)
  const surface = context(canvas)
  surface.setTransform(transform(width, height))
  surface.drawImage(stored, 0, 0)
  return canvas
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
    const width = Number(firstTagValue(page?.t256))
    const height = Number(firstTagValue(page?.t257))
    assertPixels(width, height)
    UTIF.decodeImage(bytes, page)
    const rgba = UTIF.toRGBA8(page)
    if (rgba.length < width * height * 4) {
      throw new Error('TIFF image data is incomplete')
    }
    const canvas = new OffscreenCanvas(width, height)
    context(canvas).putImageData(
      new ImageData(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: utif2 allocates a plain ArrayBuffer, never a shared one.
        new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, width * height * 4),
        width,
        height
      ),
      0,
      0
    )
    return upright(canvas, Number(firstTagValue(page?.t274)))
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

self.onmessage = ({ data }: MessageEvent<ArrayBuffer>): void => {
  convert(data).then(
    (jpeg) =>
      self.postMessage({ ok: true, jpeg } satisfies AgentImageConvertResponse, {
        transfer: [jpeg]
      }),
    (error: unknown) =>
      self.postMessage({
        ok: false,
        reason: error instanceof Refused ? error.reason : 'failed',
        error: errorMessage(error)
      } satisfies AgentImageConvertResponse)
  )
}
