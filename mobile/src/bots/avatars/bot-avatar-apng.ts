import { MAX_BOT_AVATAR_BYTES, MAX_BOT_AVATAR_SIZE } from '../../../../src/shared/bot-avatar'
import { decodeBase64Prefix } from '../../../../src/shared/file-preview/raster-image-base64-preview'
import { readPngDimensions } from '../../../../src/shared/file-preview/raster-image-dimensions'

// zlib header, at least one deflate block, and Adler-32, across all fragments of a frame.
const MIN_STREAM_BYTES = 8

// Only read chunk headers and animation controls. Skip even multi-MB IDAT/fdAT payloads.
function header(png: string, offset: number, length: number): Uint8Array | null {
  const start = Math.floor(offset / 3) * 4
  const end = Math.ceil((offset + length) / 3) * 4
  return (
    decodeBase64Prefix(png.slice(start, end), length + (offset % 3))?.subarray(offset % 3) ?? null
  )
}

// ImageIO can return the last animation frame for both indices when IDAT is a separate poster.
// Keep its compressed pixels and palette, omit acTL and the animation, and append PNG's fixed IEND.
function defaultPng(png: string, control: number, end: number): string | null {
  try {
    const prefix = atob(png.slice(0, Math.ceil(end / 3) * 4))
    return btoa(
      prefix.slice(0, control) + prefix.slice(control + 20, end) + atob('AAAAAElFTkSuQmCC')
    )
  } catch {
    return null
  }
}

function avatarHeader(png: string) {
  const bytes = (png.length / 4) * 3 - (png.endsWith('==') ? 2 : png.endsWith('=') ? 1 : 0)
  if (png.length % 4 !== 0 || bytes > MAX_BOT_AVATAR_BYTES) {
    return null
  }
  const prefix = header(png, 0, 24)
  const size = prefix && readPngDimensions(prefix)
  if (!size || size.width !== size.height || size.width > MAX_BOT_AVATAR_SIZE) {
    return null
  }
  return { bytes, side: size.width }
}

function validFrame(view: DataView, side: number, first: boolean): boolean {
  const width = view.getUint32(12)
  const height = view.getUint32(16)
  // A full first frame lets APNG4Android reuse one bitmap as later rectangles grow.
  if (first && (width !== side || height !== side)) {
    return false
  }
  return (
    width > 0 &&
    height > 0 &&
    width + view.getUint32(20) <= side &&
    height + view.getUint32(24) <= side &&
    view.getUint8(32) <= 2 &&
    view.getUint8(33) <= 1
  )
}

export function readBotAvatarApng(
  png: string,
  platform: 'android' | 'ios'
): { pixels: number } | { poster: string } | null {
  const info = avatarHeader(png)
  if (!info) {
    return null
  }
  const { bytes, side } = info

  let expected = 0
  let control = 0
  let frames = 0
  let sequence = 0
  let idatEnd = 0
  let usesFdat = false
  let frameBytes = 0
  let offset = 33 // PNG signature and IHDR
  for (let chunks = 0; chunks < 1024 && offset + 12 <= bytes; chunks++) {
    const start = offset
    const chunk = header(png, start, 34)
    if (!chunk || chunk.length < 8) {
      return null
    }
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const length = view.getUint32(0)
    const type = String.fromCharCode(...chunk.subarray(4, 8))
    offset = start + length + 12
    if (offset > bytes || chunk.length < Math.min(34, length + 8)) {
      return null
    }
    switch (type) {
      case 'IHDR':
        return null
      case 'acTL':
        if (expected || length !== 8 || idatEnd) {
          return null
        }
        expected = view.getUint32(8)
        control = start
        if (expected < 2 || expected > 120) {
          return null
        }
        break
      case 'fcTL': {
        if (
          frames >= expected ||
          ((frames > 0 || idatEnd > 0) && frameBytes < MIN_STREAM_BYTES) ||
          length !== 26 ||
          view.getUint32(8) !== sequence++
        ) {
          return null
        }
        if (platform === 'ios' && frames === 0 && idatEnd > 0) {
          const poster = defaultPng(png, control, start)
          return poster ? { poster } : null
        }
        if (!validFrame(view, side, frames === 0)) {
          return null
        }
        frames++
        usesFdat = idatEnd > 0
        frameBytes = 0
        break
      }
      case 'IDAT':
        if (!expected || (idatEnd !== 0 && idatEnd !== start)) {
          return null
        }
        idatEnd = offset
        frameBytes += length
        break
      case 'fdAT':
        if (!usesFdat || length < 4 || view.getUint32(8) !== sequence++) {
          return null
        }
        frameBytes += length - 4
        break
      case 'IEND':
        return length === 0 &&
          offset === bytes &&
          frames === expected &&
          frameBytes >= MIN_STREAM_BYTES
          ? { pixels: side * side }
          : null
    }
  }
  return null
}
