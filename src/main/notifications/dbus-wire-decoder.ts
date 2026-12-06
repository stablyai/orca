export const DBUS_MAX_MESSAGE_BYTES = 1024 * 1024
export const DBUS_MAX_SKIP_BYTES = 128 * 1024 * 1024
const MAX_NESTING_DEPTH = 64

export const DBUS_TYPE_METHOD_CALL = 1
export const DBUS_TYPE_METHOD_RETURN = 2
export const DBUS_TYPE_ERROR = 3
export const DBUS_TYPE_SIGNAL = 4

export type DbusMessage = {
  type: number
  serial: number
  path?: string
  iface?: string
  member?: string
  errorName?: string
  replySerial?: number
  sender?: string
  signature: string
  body: unknown[]
}

type ScalarReader = readonly [number, (buf: Buffer, off: number, le: boolean) => unknown]

const SCALARS: Record<string, ScalarReader> = {
  y: [1, (b, o) => b[o]],
  n: [2, (b, o, le) => (le ? b.readInt16LE(o) : b.readInt16BE(o))],
  q: [2, (b, o, le) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o))],
  i: [4, (b, o, le) => (le ? b.readInt32LE(o) : b.readInt32BE(o))],
  u: [4, (b, o, le) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o))],
  h: [4, (b, o, le) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o))],
  x: [8, (b, o, le) => (le ? b.readBigInt64LE(o) : b.readBigInt64BE(o))],
  t: [8, (b, o, le) => (le ? b.readBigUInt64LE(o) : b.readBigUInt64BE(o))],
  d: [8, (b, o, le) => (le ? b.readDoubleLE(o) : b.readDoubleBE(o))]
}

const STRING_FIELDS: Record<
  number,
  'path' | 'iface' | 'member' | 'errorName' | 'sender' | 'signature'
> = {
  1: 'path',
  2: 'iface',
  3: 'member',
  4: 'errorName',
  7: 'sender',
  8: 'signature'
}

const alignTo = (offset: number, alignment: number): number =>
  offset + ((alignment - (offset % alignment)) % alignment)

const alignmentOf = (ch: string | undefined): number =>
  !ch
    ? 0
    : 'ygv'.includes(ch)
      ? 1
      : 'nq'.includes(ch)
        ? 2
        : 'biuhsoa'.includes(ch)
          ? 4
          : 'xtd({'.includes(ch)
            ? 8
            : 0

function nextCompleteTypeEnd(signature: string, start: number, depth: number): number {
  if (depth > MAX_NESTING_DEPTH) {
    throw new Error('D-Bus signature nesting limit exceeded')
  }
  const ch = signature[start]
  if (ch === 'a') {
    return nextCompleteTypeEnd(signature, start + 1, depth + 1)
  }
  if (ch === '(' || ch === '{') {
    const close = ch === '(' ? ')' : '}'
    let cursor = start + 1
    let count = 0
    while (cursor < signature.length && signature[cursor] !== close) {
      cursor = nextCompleteTypeEnd(signature, cursor, depth + 1)
      count += 1
    }
    if (signature[cursor] !== close || count === 0 || (ch === '{' && count !== 2)) {
      throw new Error(`Malformed D-Bus container signature: ${signature}`)
    }
    return cursor + 1
  }
  if (alignmentOf(ch) === 0) {
    throw new Error(`Invalid D-Bus signature type: ${ch ?? '<eof>'}`)
  }
  return start + 1
}

function createBodyDecoder(frame: Buffer, le: boolean) {
  let offset = 0
  const align = (n: number): void => {
    offset = alignTo(offset, n)
    if (offset > frame.length) {
      throw new Error('Truncated D-Bus padding')
    }
  }
  const reserve = (bytes: number, alignment: number): number => {
    align(alignment)
    const start = offset
    if (start + bytes > frame.length) {
      throw new Error('Truncated D-Bus message')
    }
    offset += bytes
    return start
  }
  const readU32 = (): number => {
    const pos = reserve(4, 4)
    return le ? frame.readUInt32LE(pos) : frame.readUInt32BE(pos)
  }
  const readNulText = (len: number, encoding: 'utf8' | 'ascii'): string => {
    const pos = reserve(len + 1, 1)
    if (frame[pos + len] !== 0) {
      throw new Error('Malformed D-Bus string')
    }
    return frame.toString(encoding, pos, pos + len)
  }
  const readSig = (): string => readNulText(frame[reserve(1, 1)], 'ascii')

  const readArray = (sig: string, elemStart: number, depth: number): unknown => {
    const byteLen = readU32()
    const elemAlign = alignmentOf(sig[elemStart])
    if (elemAlign === 0) {
      throw new Error(`Invalid D-Bus array element: ${sig[elemStart] ?? '<eof>'}`)
    }
    // D-Bus aligns to element alignment even when byteLen === 0.
    align(elemAlign)
    const endOffset = offset + byteLen
    if (endOffset > frame.length) {
      throw new Error('D-Bus array exceeds message length')
    }
    if (sig[elemStart] === '{') {
      const keyEnd = nextCompleteTypeEnd(sig, elemStart + 1, depth + 1)
      const map = new Map<unknown, unknown>()
      while (offset < endOffset) {
        align(8)
        map.set(readValue(sig, elemStart + 1, depth + 1), readValue(sig, keyEnd, depth + 1))
      }
      if (offset !== endOffset) {
        throw new Error('Misaligned D-Bus dict array')
      }
      return map
    }
    const items: unknown[] = []
    while (offset < endOffset) {
      items.push(readValue(sig, elemStart, depth + 1))
    }
    if (offset !== endOffset) {
      throw new Error('Misaligned D-Bus array')
    }
    return items
  }

  const readValue = (sig: string, index: number, depth: number): unknown => {
    if (depth > MAX_NESTING_DEPTH) {
      throw new Error('D-Bus value nesting limit exceeded')
    }
    const ch = sig[index]
    const scalar = ch ? SCALARS[ch] : undefined
    if (scalar) {
      return scalar[1](frame, reserve(scalar[0], scalar[0]), le)
    }
    switch (ch) {
      case 'b': {
        const raw = readU32()
        if (raw > 1) {
          throw new Error(`Invalid D-Bus boolean: ${raw}`)
        }
        return raw === 1
      }
      case 's':
      case 'o':
        return readNulText(readU32(), 'utf8')
      case 'g':
        return readSig()
      case 'v': {
        const inner = readSig()
        if (inner.length === 0 || nextCompleteTypeEnd(inner, 0, depth + 1) !== inner.length) {
          throw new Error(`Invalid D-Bus variant signature: ${inner}`)
        }
        return readValue(inner, 0, depth + 1)
      }
      case 'a':
        return readArray(sig, index + 1, depth)
      case '(': {
        align(8)
        const endIdx = nextCompleteTypeEnd(sig, index, depth)
        const fields: unknown[] = []
        for (let cursor = index + 1; cursor < endIdx - 1;) {
          fields.push(readValue(sig, cursor, depth + 1))
          cursor = nextCompleteTypeEnd(sig, cursor, depth + 1)
        }
        return fields
      }
      default:
        throw new Error(`Unsupported D-Bus type: ${ch ?? '<eof>'}`)
    }
  }

  return {
    offset: () => offset,
    readSequence: (nextOffset: number, signature: string): unknown[] => {
      offset = nextOffset
      const values: unknown[] = []
      for (let cursor = 0; cursor < signature.length;) {
        values.push(readValue(signature, cursor, 0))
        cursor = nextCompleteTypeEnd(signature, cursor, 0)
      }
      return values
    }
  }
}

export function peekDbusFrameLength(buffer: Buffer, start = 0): number | null {
  if (buffer.length - start < 16) {
    return null
  }
  const endian = buffer[start]
  if ((endian !== 0x6c && endian !== 0x42) || buffer[start + 3] !== 1) {
    throw new Error('Invalid D-Bus message header')
  }
  const le = endian === 0x6c
  const bodyLen = le ? buffer.readUInt32LE(start + 4) : buffer.readUInt32BE(start + 4)
  const fieldsLen = le ? buffer.readUInt32LE(start + 12) : buffer.readUInt32BE(start + 12)
  const totalLen = alignTo(16 + fieldsLen, 8) + bodyLen
  if (
    fieldsLen > DBUS_MAX_SKIP_BYTES ||
    bodyLen > DBUS_MAX_SKIP_BYTES ||
    totalLen > DBUS_MAX_SKIP_BYTES
  ) {
    throw new Error('D-Bus message exceeds size limit')
  }
  return totalLen
}

export function decodeDbusMessage(
  buffer: Buffer,
  start = 0
): { message: DbusMessage; bytesRead: number } | null {
  const totalLen = peekDbusFrameLength(buffer, start)
  if (totalLen === null) {
    return null
  }
  if (totalLen > DBUS_MAX_MESSAGE_BYTES) {
    throw new Error('D-Bus message exceeds size limit')
  }
  if (buffer.length - start < totalLen) {
    return null
  }
  const le = buffer[start] === 0x6c
  const serial = le ? buffer.readUInt32LE(start + 8) : buffer.readUInt32BE(start + 8)
  const fieldsLen = le ? buffer.readUInt32LE(start + 12) : buffer.readUInt32BE(start + 12)
  const headerEnd = alignTo(16 + fieldsLen, 8)
  const frame = buffer.subarray(start, start + totalLen)
  const decoder = createBodyDecoder(frame, le)
  const [headerFields] = decoder.readSequence(12, 'a(yv)')
  if (decoder.offset() !== 16 + fieldsLen || !Array.isArray(headerFields)) {
    throw new Error('Malformed D-Bus header fields')
  }
  const message: DbusMessage = { type: frame[1], serial, signature: '', body: [] }
  for (const entry of headerFields) {
    if (!Array.isArray(entry)) {
      continue
    }
    const [code, val] = entry
    const stringKey = typeof code === 'number' ? STRING_FIELDS[code] : undefined
    if (stringKey && typeof val === 'string') {
      message[stringKey] = val
    } else if (code === 5 && typeof val === 'number') {
      message.replySerial = val
    }
  }
  message.body = decoder.readSequence(headerEnd, message.signature)
  if (decoder.offset() !== totalLen) {
    throw new Error('Malformed D-Bus message body length')
  }
  return { message, bytesRead: totalLen }
}
