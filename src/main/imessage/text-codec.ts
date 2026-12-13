// Only the typedstream NSString frame verified by the self-chat probe.
const header = Buffer.from(
  '040b73747265616d747970656481e803840140848484124e5341747472696275746564537472696e67008484084e534f626a656374008592848484084e53537472696e67019484012b',
  'hex'
)
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export const MAX_BODY_BYTES = 262_144

export function decodeBody(plain: unknown, rich: unknown): string | null {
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
    if (!buf.subarray(0, header.length).equals(header)) {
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
    const text = utf8.decode(payload)
    return text.trim() && !text.includes('\ufffc') ? text : null
  } catch {
    return null
  }
}

export function canonicalEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const value = raw.replace(/^(?:iMessage;-;)?(?:mailto:|E:)?/i, '')
  return /^[^\s:;@]+@[^\s:;@]+$/.test(value) ? value.toLowerCase() : null
}
