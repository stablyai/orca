// Only verified typedstream string frames: immutable for text, mutable for photo captions.
const headers = [
  '040b73747265616d747970656481e803840140848484124e5341747472696275746564537472696e67008484084e534f626a656374008592848484084e53537472696e67019484012b',
  '040b73747265616d747970656481e803840140848484194e534d757461626c6541747472696275746564537472696e67008484124e5341747472696275746564537472696e67008484084e534f626a6563740085928484840f4e534d757461626c65537472696e67018484084e53537472696e67019584012b'
].map((hex) => Buffer.from(hex, 'hex'))
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export const MAX_BODY_BYTES = 262_144

export function decodeBody(plain: unknown, rich: unknown, photo = false): string | null {
  if (!(plain instanceof Uint8Array) && !(rich instanceof Uint8Array)) {
    return null
  }
  const bytes = plain instanceof Uint8Array ? plain : rich
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX_BODY_BYTES) {
    return null
  }
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
  let payload = buf
  if (!(plain instanceof Uint8Array)) {
    const header = headers
      .slice(0, photo ? 2 : 1)
      .find((frame) => buf.subarray(0, frame.length).equals(frame))
    if (!header) {
      return null
    }
    let start = header.length
    const marker = buf[start++]
    const width = marker < 128 ? 0 : marker === 0x81 ? 2 : marker === 0x82 ? 4 : -1
    if (width < 0 || start + width > buf.length) {
      return null
    }
    const size = width ? buf.readUIntLE(start, width) : marker
    start += width
    if (buf[start + size] !== 0x86) {
      return null
    }
    payload = buf.subarray(start, start + size)
  }
  try {
    const decoded = utf8.decode(payload)
    // U+FFFC stands for each photo; echoes can add junk, which must not pass as a caption.
    const text = photo ? decoded.replaceAll(/[\0\ufffc-\uffff]/g, ' ').trim() : decoded
    return text.trim() && !text.includes('\ufffc') ? text : null
  } catch {
    return null
  }
}
