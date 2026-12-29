import { promisify } from 'node:util'
import { crc32, inflate } from 'node:zlib'
import { isBotAvatarImage } from '#shared/bot-avatar'

const PNG_SIGNATURE_BYTES = 8

// Every chunk whole with its checksum, image data that decodes, and nothing after the end: a write cut
// short (a crash, a full disk) or a PNG without usable pixels reads as none, so it is drawn again.
function hasWholeChunks(png: Uint8Array): Promise<boolean> | false {
  const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength)
  let at = PNG_SIGNATURE_BYTES
  const data: Buffer[] = []
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at)
    const end = at + 12 + length
    if (end > bytes.length) {
      return false
    }
    const type = bytes.toString('latin1', at + 4, at + 8)
    if (crc32(bytes.subarray(at + 4, at + 8 + length)) !== bytes.readUInt32BE(at + 8 + length)) {
      return false
    }
    if (type === 'IDAT') {
      data.push(bytes.subarray(at + 8, at + 8 + length))
    }
    if (type === 'IEND') {
      return length === 0 && end === bytes.length && pixelsInflate(bytes, data)
    }
    at = end
  }
  return false
}

// Bytes per pixel by 8-bit color type: gray, RGB, gray and alpha, RGBA. A window's canvas never writes a
// palette, so an indexed PNG (which would need its palette checked too) is refused.
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 }

// The image data decompresses, within the size its header gives, to exactly that size, row by valid row.
const inflateAsync = promisify(inflate)

// Off the main thread: zlib's pool does the inflating.
async function pixelsInflate(png: Buffer, data: Buffer[]): Promise<boolean> {
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const channels = CHANNELS[png[25] ?? -1]
  if (
    data.length === 0 ||
    png[24] !== 8 ||
    png[26] !== 0 ||
    png[27] !== 0 ||
    png[28] !== 0 ||
    !channels
  ) {
    return false
  }
  const size = height * (1 + width * channels)
  try {
    const pixels = await inflateAsync(Buffer.concat(data), { maxOutputLength: size })
    if (pixels.length !== size) {
      return false
    }
    // Each row opens with its filter, 0 to 4.
    for (let row = 0; row < size; row += 1 + width * channels) {
      if ((pixels[row] ?? 5) > 4) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

export async function isCompleteBotAvatarPng(png: Uint8Array): Promise<boolean> {
  return isBotAvatarImage(png) && (await hasWholeChunks(png))
}
