// Pure RIFF/WEBP byte scanner that detects animated WebP images without decoding.

export const BOT_AVATAR_ANIMATED_WEBP_UNSUPPORTED = 'bot_avatar_animated_webp'

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > bytes.byteLength) {
    return false
  }
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) {
      return false
    }
  }
  return true
}

function readU32Le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      ((bytes[offset + 3]! << 24) >>> 0)) >>>
    0
  )
}

/** True when `bytes` is a RIFF/WEBP container carrying VP8X animation flags or ANIM/ANMF chunks. */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12 || !matchesAscii(bytes, 0, 'RIFF') || !matchesAscii(bytes, 8, 'WEBP')) {
    return false
  }
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const chunkSize = readU32Le(bytes, offset + 4)
    if (matchesAscii(bytes, offset, 'VP8X')) {
      if (chunkSize >= 4 && offset + 12 <= bytes.byteLength && (bytes[offset + 8]! & 0x02) !== 0) {
        return true
      }
    } else if (matchesAscii(bytes, offset, 'ANIM') || matchesAscii(bytes, offset, 'ANMF')) {
      return true
    }
    const nextOffset = offset + 8 + chunkSize + (chunkSize & 1)
    if (nextOffset <= offset || nextOffset > bytes.byteLength) {
      break
    }
    offset = nextOffset
  }
  return false
}
