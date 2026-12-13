import UTIF from 'utif2'
import { tiffFirstPage } from '../../../shared/file-content/agent-image-container-structure'

// What utif2 decodes for scans and exports: none, CCITT, LZW, JPEG, Deflate, PackBits. It writes
// black pixels for anything else rather than failing.
const UTIF_COMPRESSIONS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 32773, 32946])

// The bit depths utif2's toRGBA8 draws in a worker for white-is-zero, black-is-zero, RGB and
// palette. It leaves any other combination transparent, and CMYK needs `window`.
const UTIF_DRAWN_BITS: Record<number, readonly number[]> = {
  0: [1, 4, 8, 16],
  1: [1, 2, 8, 16, 32],
  2: [8, 16, 32],
  3: [1, 2, 4, 8]
}

const DEFLATE_COMPRESSIONS = new Set([8, 32946])
const INFLATE_PROBE_SLICE_BYTES = 1024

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

function context(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('Canvas is unavailable')
  }
  return context
}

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

/** The first directory of a decodable TIFF; throws when the file is damaged or its compression
 *  is one utif2 would silently turn black. */
export function readDecodableTiffPage(
  bytes: ArrayBuffer
): NonNullable<ReturnType<typeof tiffFirstPage>> {
  const first = tiffFirstPage(new DataView(bytes))
  if (!first || !UTIF_COMPRESSIONS.has(first.compression)) {
    throw new Error('TIFF is damaged or uses a compression this decoder lacks')
  }
  return first
}

function tagValues(page: UTIF.IFD, tag: string): number[] {
  const value = page[tag]
  return Array.isArray(value) ? value.map(Number) : []
}

function assertDecodablePage(page: UTIF.IFD, maxPixels: number): void {
  const bits = tagValues(page, 't258')
  const samples = tagValues(page, 't277')[0] ?? 1
  // Why: utif2 sizes its buffers from these tags, so a damaged file could ask for gigabytes.
  const tileWidth = tagValues(page, 't322')[0] ?? 1
  const tileHeight = tagValues(page, 't323')[0] ?? 1
  if (
    bits.length > 5 ||
    bits.some((bit) => !(bit >= 1 && bit <= 32)) ||
    !(samples >= 1 && samples <= 5) ||
    !(tileWidth >= 1 && tileHeight >= 1 && tileWidth * tileHeight <= maxPixels) ||
    tagValues(page, 't284')[0] === 2
  ) {
    throw new Error('TIFF uses a pixel layout this decoder lacks')
  }
}

function sampleCount(page: UTIF.IFD): number {
  return tagValues(page, 't277')[0] ?? (tagValues(page, 't258').length || 1)
}

// Why: checked after decodeImage, which turns JPEG-compressed YCbCr into RGB and says so in t262.
function assertDrawablePhotometric(page: UTIF.IFD): void {
  const bits = tagValues(page, 't258')[0] ?? 1
  const photometric = tagValues(page, 't262')[0] ?? (bits === 1 ? 0 : 2)
  const samples = sampleCount(page)
  const drawn =
    (photometric === 6 && tagValues(page, 't278').length > 0) ||
    (UTIF_DRAWN_BITS[photometric]?.includes(bits) === true &&
      (photometric !== 2 || (bits === 8 ? samples !== 2 : samples === 3 || samples === 4)))
  if (!drawn) {
    throw new Error('TIFF uses a pixel layout this decoder lacks')
  }
}

/** Whether raw Deflate data inflates to at most `limit` bytes, read a slice at a time. */
async function inflatesWithin(data: Uint8Array, limit: number): Promise<boolean> {
  let position = 0
  const source = new ReadableStream<BufferSource>(
    {
      pull(controller) {
        if (position >= data.length) {
          controller.close()
          return
        }
        controller.enqueue(data.slice(position, (position += INFLATE_PROBE_SLICE_BYTES)))
      }
    },
    { highWaterMark: 0 }
  )
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        return true
      }
      total += value.byteLength
      if (total > limit) {
        await reader.cancel()
        return false
      }
    }
  } catch {
    // Why: padded or truncated strips that pako reads fail here. Output lost with the failing
    // slice is at most ~1032x its 1KB, so utif2 stays within the limit plus about 1MB.
    return total <= limit
  }
}

// Why: utif2 reads strip bytes past the end of the file as zeros and inflates a whole Deflate
// strip before checking its size, so a damaged or hostile file would draw black or exhaust memory.
async function assertStripData(
  page: UTIF.IFD,
  bytes: ArrayBuffer,
  compression: number
): Promise<void> {
  // The offsets, counts and row size utif2's decodeImage reads.
  const tiled = page.t322 !== undefined
  const width = Number(page.t256?.[0])
  const height = Number(page.t257?.[0])
  const bitsPerPixel = (tagValues(page, 't258')[0] ?? 1) * (tagValues(page, 't277')[0] ?? 1)
  const blockWidth = tiled ? Number(page.t322?.[0]) : width
  const rowBytes = Math.ceil((blockWidth * bitsPerPixel) / 8)
  const offsets = tagValues(page, tiled || page.t273 === undefined ? 't324' : 't273')
  const counts =
    compression === 1 && !tiled && offsets.length === 1
      ? [height * Math.ceil((width * bitsPerPixel) / 8)]
      : tagValues(page, tiled || page.t279 === undefined ? 't325' : 't279')
  if (
    offsets.length === 0 ||
    offsets.length !== counts.length ||
    offsets.some((offset, i) => !(counts[i] > 0) || offset + counts[i] > bytes.byteLength)
  ) {
    throw new Error('TIFF image data lies outside the file')
  }
  if (!DEFLATE_COMPRESSIONS.has(compression)) {
    return
  }
  const blockRows = tiled
    ? Number(page.t323?.[0])
    : Math.min(tagValues(page, 't278')[0] ?? height, height)
  const limit = rowBytes * blockRows
  if (!(Number.isFinite(limit) && limit > 0)) {
    throw new Error('TIFF uses a pixel layout this decoder lacks')
  }
  for (const [i, offset] of offsets.entries()) {
    // utif2 inflates each strip without its 2-byte zlib header and 4-byte checksum.
    const strip = new Uint8Array(bytes, offset + 2, Math.max(0, counts[i] - 6))
    if (!(await inflatesWithin(strip, limit))) {
      throw new Error('TIFF compressed data is damaged or expands past the image size')
    }
  }
}

/** The first page of a TIFF on a canvas of its own size; throws when it is damaged, uses an
 *  unsupported compression, or exceeds `maxPixels` or `maxEdge`. */
export async function decodeTiffFirstPage(
  bytes: ArrayBuffer,
  maxPixels: number,
  maxEdge = Infinity
): Promise<OffscreenCanvas> {
  const first = readDecodableTiffPage(bytes)
  let source = bytes
  if (first.severalPages) {
    // Why: utif2 walks the whole directory chain, and a damaged later page directory must not be parsed (SubIFD and EXIF directories still are).
    source = bytes.slice(0)
    new DataView(source).setUint32(first.nextOffset, 0)
  }
  const [page] = UTIF.decode(source)
  const width = Number(page?.t256?.[0])
  const height = Number(page?.t257?.[0])
  if (
    !(width > 0 && height > 0) ||
    width * height > maxPixels ||
    width > maxEdge ||
    height > maxEdge
  ) {
    throw new Error('Image is empty or too large')
  }
  assertDecodablePage(page, maxPixels)
  await assertStripData(page, source, first.compression)
  UTIF.decodeImage(source, page)
  assertDrawablePhotometric(page)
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
  return upright(canvas, Number(page?.t274?.[0]))
}
