// A shared avatar keeps only the chunks that draw it: text, EXIF, time and other metadata stay home.
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const chunkType = (type: string): number => Buffer.from(type, 'latin1').readUInt32BE(0)
const DRAWING_CHUNKS = new Set(
  ['IHDR', 'PLTE', 'tRNS', 'gAMA', 'sRGB', 'IDAT', 'IEND'].map(chunkType)
)
const IEND = chunkType('IEND')

/** The PNG with every non-drawing chunk dropped; null when it isn't a well-formed PNG. */
export function stripPngMetadata(png: Uint8Array): Buffer | null {
  const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength)
  if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return null
  }
  // Copy runs of kept chunks, so a PNG of millions of tiny chunks costs no per-chunk allocation.
  const kept: Buffer[] = []
  let runStart = 0
  let offset = PNG_SIGNATURE.length
  while (offset + 12 <= bytes.length) {
    const end = offset + 12 + bytes.readUInt32BE(offset)
    if (end > bytes.length) {
      return null
    }
    const type = bytes.readUInt32BE(offset + 4)
    if (!DRAWING_CHUNKS.has(type)) {
      if (runStart < offset) {
        kept.push(bytes.subarray(runStart, offset))
      }
      runStart = end
    }
    offset = end
    if (type === IEND) {
      kept.push(bytes.subarray(runStart, end))
      return Buffer.concat(kept)
    }
  }
  return null
}
