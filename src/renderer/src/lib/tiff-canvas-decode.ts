import UTIF from 'utif2'
import { tiffFirstPage } from '../../../shared/file-content/agent-image-container-structure'

// What utif2 decodes for scans and exports: none, CCITT, LZW, JPEG, Deflate, PackBits. It writes
// black pixels for anything else rather than failing.
const UTIF_COMPRESSIONS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 32773, 32946])

// The photometric interpretations utif2's toRGBA8 draws in a worker (white-is-zero, black-is-zero,
// RGB, palette; YCbCr only with rows per strip). It leaves others transparent, and CMYK needs `window`.
const UTIF_PHOTOMETRIC = new Set([0, 1, 2, 3])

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

// Why: checked after decodeImage, which turns JPEG-compressed YCbCr into RGB and says so in t262.
function assertDrawablePhotometric(page: UTIF.IFD): void {
  const photometric = tagValues(page, 't262')[0] ?? 2
  if (
    !UTIF_PHOTOMETRIC.has(photometric) &&
    !(photometric === 6 && tagValues(page, 't278').length > 0)
  ) {
    throw new Error('TIFF uses a pixel layout this decoder lacks')
  }
}

/** The first page of a TIFF on a canvas of its own size; throws when it is damaged, uses an
 *  unsupported compression, or exceeds `maxPixels` or `maxEdge`. */
export function decodeTiffFirstPage(
  bytes: ArrayBuffer,
  maxPixels: number,
  maxEdge = Infinity
): OffscreenCanvas {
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
