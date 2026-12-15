import {
  HEADER_FIELDS,
  alignmentOf,
  dbusArray,
  dbusNumber,
  dbusString,
  splitSignature,
  type DbusMessage
} from './dbus-wire-types'

class Reader {
  offset: number

  constructor(
    private readonly buffer: Buffer,
    private readonly littleEndian: boolean,
    offset = 0,
    // Alignment is relative to the message start, which may precede this buffer's offset 0.
    private readonly alignBase = 0
  ) {
    this.offset = offset
  }

  align(alignment: number): void {
    const position = this.offset + this.alignBase
    this.offset += (alignment - (position % alignment)) % alignment
  }

  private take(alignment: number, bytes: number): number {
    this.align(alignment)
    const at = this.offset
    if (at + bytes > this.buffer.length) {
      throw new Error('Truncated D-Bus message')
    }
    this.offset += bytes
    return at
  }

  read(type: string): unknown {
    const b = this.buffer
    const le = this.littleEndian
    switch (type[0]) {
      case 'y':
        return b.readUInt8(this.take(1, 1))
      case 'b': {
        const raw = this.uint32()
        if (raw !== 0 && raw !== 1) {
          throw new Error(`Invalid D-Bus boolean value: ${raw}`)
        }
        return raw === 1
      }
      case 'n':
        return le ? b.readInt16LE(this.take(2, 2)) : b.readInt16BE(this.take(2, 2))
      case 'q':
        return le ? b.readUInt16LE(this.take(2, 2)) : b.readUInt16BE(this.take(2, 2))
      case 'i':
        return le ? b.readInt32LE(this.take(4, 4)) : b.readInt32BE(this.take(4, 4))
      case 'u':
      case 'h':
        return this.uint32()
      case 'x':
        return le ? b.readBigInt64LE(this.take(8, 8)) : b.readBigInt64BE(this.take(8, 8))
      case 't':
        return le ? b.readBigUInt64LE(this.take(8, 8)) : b.readBigUInt64BE(this.take(8, 8))
      case 'd':
        return le ? b.readDoubleLE(this.take(8, 8)) : b.readDoubleBE(this.take(8, 8))
      case 's':
      case 'o':
      case 'g': {
        const length = type[0] === 'g' ? b.readUInt8(this.take(1, 1)) : this.uint32()
        const at = this.take(1, length + 1)
        return b.toString('utf8', at, at + length)
      }
      case 'v': {
        const signature = dbusString(this.read('g'))
        if (splitSignature(signature).length !== 1) {
          throw new Error(`D-Bus variant needs one complete type, got ${signature}`)
        }
        return this.read(signature)
      }
      case 'a': {
        const elementType = type.slice(1)
        const length = this.uint32()
        this.align(alignmentOf(elementType))
        const end = this.offset + length
        if (end > b.length) {
          throw new Error('Truncated D-Bus array')
        }
        if (elementType === 'y') {
          this.offset = end
          return Buffer.from(b.subarray(end - length, end))
        }
        const items: unknown[] = []
        const entryTypes =
          elementType[0] === '{' ? splitSignature(elementType.slice(1, -1)) : undefined
        while (this.offset < end) {
          if (entryTypes) {
            this.align(8)
            items.push([this.read(entryTypes[0]), this.read(entryTypes[1])])
          } else {
            items.push(this.read(elementType))
          }
        }
        if (this.offset !== end) {
          throw new Error('D-Bus array element runs past the array length')
        }
        return items
      }
      case '(': {
        this.align(8)
        return splitSignature(type.slice(1, -1)).map((fieldType) => this.read(fieldType))
      }
      default:
        throw new Error(`Unsupported D-Bus type: ${type}`)
    }
  }

  private uint32(): number {
    const at = this.take(4, 4)
    return this.littleEndian ? this.buffer.readUInt32LE(at) : this.buffer.readUInt32BE(at)
  }
}

/** Total byte length of the message at the start of `buffer`, or null until its fixed header has arrived. */
export function dbusMessageLength(buffer: Buffer): number | null {
  if (buffer.length < 16) {
    return null
  }
  const littleEndian = buffer[0] === 0x6c
  const bodyLength = littleEndian ? buffer.readUInt32LE(4) : buffer.readUInt32BE(4)
  const fieldsLength = littleEndian ? buffer.readUInt32LE(12) : buffer.readUInt32BE(12)
  const headerLength = 16 + fieldsLength
  return headerLength + ((8 - (headerLength % 8)) % 8) + bodyLength
}

export function decodeDbusMessage(buffer: Buffer): DbusMessage {
  const endian = buffer[0]
  if (endian !== 0x6c && endian !== 0x42) {
    throw new Error('Invalid D-Bus endianness marker')
  }
  const littleEndian = endian === 0x6c
  const header = new Reader(buffer, littleEndian, 4)
  const bodyLength = dbusNumber(header.read('u'))
  const serial = dbusNumber(header.read('u'))
  const fields = dbusArray(header.read('a(yv)'))
  header.align(8)
  const type = buffer[1]
  if (type !== 1 && type !== 2 && type !== 3 && type !== 4) {
    throw new Error(`Unknown D-Bus message type ${type}`)
  }
  const message: DbusMessage = {
    type,
    flags: buffer[2],
    serial,
    signature: '',
    body: []
  }
  for (const field of fields) {
    const [code, value] = dbusArray(field)
    const name = HEADER_FIELDS.find(([, fieldCode]) => fieldCode === code)?.[0]
    if (name === 'replySerial') {
      message.replySerial = dbusNumber(value)
    } else if (name) {
      message[name] = dbusString(value)
    }
  }
  const bodyStart = header.offset
  if (bodyStart + bodyLength > buffer.length) {
    throw new Error('Truncated D-Bus body')
  }
  const body = new Reader(buffer.subarray(bodyStart, bodyStart + bodyLength), littleEndian)
  message.body = splitSignature(message.signature).map((type) => body.read(type))
  if (body.offset !== bodyLength) {
    throw new Error('Trailing bytes in D-Bus message body')
  }
  return message
}
