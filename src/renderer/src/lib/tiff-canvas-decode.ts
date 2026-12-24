import UTIF from 'utif2'
import { tiffFirstPage } from '../../../shared/file-content/agent-image-container-structure'

// What utif2 decodes for scans and exports: none, CCITT, LZW, JPEG, Deflate, PackBits. It writes
// black pixels for anything else rather than failing.
const UTIF_COMPRESSIONS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 32773, 32946])

// Bit depths toRGBA8 draws per photometric; CMYK needs `window` and YCbCr ignores subsampling.
const UTIF_DRAWN_BITS: Record<number, readonly number[]> = {
  0: [1, 4, 8, 16],
  1: [1, 2, 8, 16, 32],
  2: [8, 16, 32],
  3: [1, 2, 4, 8]
}

const DEFLATE_COMPRESSIONS = new Set([8, 32946])
const JPEG_COMPRESSIONS = new Set([6, 7])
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

// Why: toRGBA8 reads the sample count with a fallback decodeImage lacks, so both must agree.
function sampleCount(page: UTIF.IFD): number | null {
  const declared = tagValues(page, 't277')[0]
  const bitCount = tagValues(page, 't258').length
  return declared ?? (bitCount <= 1 ? 1 : null)
}

// toRGBA8's YCbCr branch reads 8-bit strips as Y0 Y1 Cb Cr per pair of pixels.
function isPackedYCbCr(page: UTIF.IFD): boolean {
  const subsampling = tagValues(page, 't530')
  const compression = tagValues(page, 't259')[0] ?? 1
  return (
    tagValues(page, 't262')[0] === 6 &&
    tagValues(page, 't258').length > 0 &&
    tagValues(page, 't258').every((bit) => bit === 8) &&
    sampleCount(page) === 3 &&
    subsampling[0] === 2 &&
    subsampling[1] === 1 &&
    Number(page.t256?.[0]) % 2 === 0 &&
    page.t322 === undefined &&
    tagValues(page, 't278').length > 0 &&
    !JPEG_COMPRESSIONS.has(compression)
  )
}

/** Throws unless toRGBA8 draws this photometric, bit depth and sample count correctly. */
function assertDrawableLayout(page: UTIF.IFD, littleEndian: boolean): void {
  const bits = tagValues(page, 't258')
  const depth = bits[0] ?? 1
  const photometric = tagValues(page, 't262')[0] ?? (depth === 1 ? 0 : 2)
  const samples = sampleCount(page)
  const drawn =
    isPackedYCbCr(page) ||
    (samples !== null &&
      bits.every((bit) => bit === depth) &&
      UTIF_DRAWN_BITS[photometric]?.includes(depth) === true &&
      // Why: 32-bit samples are read as host-order floats; the RGB branch only guesses at swapping.
      (depth !== 32 || (littleEndian && tagValues(page, 't339')[0] === 3)) &&
      (photometric === 2
        ? depth === 8
          ? samples !== 2
          : samples === 3 || samples === 4
        : samples === 1 || (depth === 8 && photometric !== 0)))
  if (!drawn) {
    throw new Error('TIFF uses a pixel layout this decoder lacks')
  }
}

/** How much raw Deflate data inflates to, stopping past `max`; read in 1KB slices up to
 *  `fineFrom` and a byte at a time after it, so a failure loses at most one byte's output. */
async function inflatedSize(
  data: Uint8Array,
  max: number,
  fineFrom: number
): Promise<{ size: number; failedAt: number | null }> {
  let position = 0
  const source = new ReadableStream<BufferSource>(
    {
      pull(controller) {
        if (position >= data.length) {
          controller.close()
          return
        }
        const step = position < fineFrom ? INFLATE_PROBE_SLICE_BYTES : 1
        controller.enqueue(data.slice(position, (position += step)))
      }
    },
    { highWaterMark: 0 }
  )
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        return { size, failedAt: null }
      }
      size += value.byteLength
      if (size > max) {
        await reader.cancel()
        return { size, failedAt: null }
      }
    }
  } catch {
    return { size, failedAt: position }
  }
}

/** Whether raw Deflate data inflates to exactly `size` bytes, as utif2 copies no other. */
async function inflatesTo(data: Uint8Array, size: number): Promise<boolean> {
  let probe = await inflatedSize(data, size, data.length)
  if (probe.failedAt !== null) {
    // Why: padding after a complete stream fails like truncation; re-read the failing slice a
    // byte at a time to count all the output pako would keep.
    probe = await inflatedSize(data, size, probe.failedAt - 2 * INFLATE_PROBE_SLICE_BYTES)
  }
  return probe.size === size
}

// Why: utif2 zero-fills missing or short strips and inflates Deflate strips unbounded.
async function assertStripData(
  page: UTIF.IFD,
  bytes: ArrayBuffer,
  compression: number
): Promise<void> {
  // The offsets, counts and block sizes utif2's decodeImage reads.
  const tiled = page.t322 !== undefined
  const width = Number(page.t256?.[0])
  const height = Number(page.t257?.[0])
  const bitsPerPixel = isPackedYCbCr(page)
    ? 16
    : (tagValues(page, 't258')[0] ?? 1) * (tagValues(page, 't277')[0] ?? 1)
  const blockWidth = tiled ? Number(page.t322?.[0]) : width
  const blockHeight = tiled
    ? Number(page.t323?.[0])
    : Math.min(tagValues(page, 't278')[0] ?? height, height)
  const rowBytes = Math.ceil((blockWidth * bitsPerPixel) / 8)
  if (!(rowBytes > 0 && blockHeight > 0 && Number.isFinite(rowBytes * blockHeight))) {
    throw new Error('TIFF uses a pixel layout this decoder lacks')
  }
  const blocksAcross = tiled ? Math.ceil(width / blockWidth) : 1
  const blockCount = blocksAcross * Math.ceil(height / blockHeight)
  // A last strip holds only the rows left; tiles are always whole.
  const blockBytes = (i: number): number =>
    rowBytes * (tiled ? blockHeight : Math.min(blockHeight, height - i * blockHeight))
  const offsets = tagValues(page, tiled || page.t273 === undefined ? 't324' : 't273')
  const counts =
    compression === 1 && !tiled && offsets.length === 1
      ? [height * Math.ceil((width * bitsPerPixel) / 8)]
      : tagValues(page, tiled || page.t279 === undefined ? 't325' : 't279')
  if (
    offsets.length !== blockCount ||
    offsets.length !== counts.length ||
    offsets.some((offset, i) => !(counts[i] > 0) || offset + counts[i] > bytes.byteLength) ||
    (compression === 1 && counts.some((count, i) => count < blockBytes(i)))
  ) {
    throw new Error('TIFF image data is missing or lies outside the file')
  }
  if (!DEFLATE_COMPRESSIONS.has(compression)) {
    return
  }
  for (const [i, offset] of offsets.entries()) {
    // utif2 inflates each strip without its 2-byte zlib header and 4-byte checksum.
    const strip = new Uint8Array(bytes, offset + 2, Math.max(0, counts[i] - 6))
    if (!(await inflatesTo(strip, blockBytes(i)))) {
      throw new Error('TIFF compressed data is damaged or expands past the image size')
    }
  }
}

// JPEG start-of-frame markers: every SOFn except DHT (C4), JPG (C8) and DAC (CC).
const JPEG_FRAME_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf
])

// Why: utif2's JPEG decoders size their buffers from each frame header, not the TIFF tags, and
// entropy-coded data never holds a bare 0xFF 0xCn, so a scan finds every frame they would read.
function assertJpegFrames(
  page: UTIF.IFD,
  bytes: ArrayBuffer,
  maxPixels: number,
  maxEdge: number
): void {
  const data = new Uint8Array(bytes)
  const tiled = page.t322 !== undefined
  const offsets = tagValues(page, tiled || page.t273 === undefined ? 't324' : 't273')
  const counts = tagValues(page, tiled || page.t279 === undefined ? 't325' : 't279')
  const interchange = tagValues(page, 't513')[0]
  const ranges: [Uint8Array, number, number][] = [
    [Uint8Array.from(tagValues(page, 't347')), 0, tagValues(page, 't347').length],
    ...offsets.map((offset, i): [Uint8Array, number, number] => [data, offset, offset + counts[i]])
  ]
  if (interchange !== undefined) {
    ranges.push([data, interchange, data.length])
  }
  for (const [source, start, end] of ranges) {
    for (let i = start; i + 8 < Math.min(end, source.length); i++) {
      if (source[i] === 0xff && JPEG_FRAME_MARKERS.has(source[i + 1])) {
        const frameHeight = (source[i + 5] << 8) | source[i + 6]
        const frameWidth = (source[i + 7] << 8) | source[i + 8]
        if (frameWidth * frameHeight > maxPixels || frameWidth > maxEdge || frameHeight > maxEdge) {
          throw new Error('Image is empty or too large')
        }
      }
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
  const littleEndian = new DataView(bytes).getUint16(0) === 0x4949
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
  // Why: JPEG decoding rewrites YCbCr as RGB, so only its result can be checked.
  if (!JPEG_COMPRESSIONS.has(first.compression)) {
    assertDrawableLayout(page, littleEndian)
  }
  await assertStripData(page, source, first.compression)
  if (JPEG_COMPRESSIONS.has(first.compression)) {
    assertJpegFrames(page, source, maxPixels, maxEdge)
  }
  UTIF.decodeImage(source, page)
  assertDrawableLayout(page, littleEndian)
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
