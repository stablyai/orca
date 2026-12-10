import {
  HEADER_FIELDS,
  alignmentOf,
  dbusArray,
  dbusBuffer,
  dbusNumber,
  dbusString,
  splitSignature,
  type DbusMessage
} from './dbus-wire-types'

function toBigInt(value: unknown): bigint {
  return typeof value === 'bigint' ? value : BigInt(dbusNumber(value))
}

class Writer {
  private buffer = Buffer.alloc(256)
  offset = 0

  private reserve(bytes: number): void {
    if (this.offset + bytes <= this.buffer.length) {
      return
    }
    const next = Buffer.alloc(Math.max(this.buffer.length * 2, this.offset + bytes))
    this.buffer.copy(next, 0, 0, this.offset)
    this.buffer = next
  }

  align(alignment: number): void {
    const padding = (alignment - (this.offset % alignment)) % alignment
    this.reserve(padding)
    this.buffer.fill(0, this.offset, this.offset + padding)
    this.offset += padding
  }

  fixed(alignment: number, bytes: number, write: (buffer: Buffer, offset: number) => void): void {
    this.align(alignment)
    this.reserve(bytes)
    write(this.buffer, this.offset)
    this.offset += bytes
  }

  raw(bytes: Buffer): void {
    this.reserve(bytes.length)
    bytes.copy(this.buffer, this.offset)
    this.offset += bytes.length
  }

  patchUint32(offset: number, value: number): void {
    this.buffer.writeUInt32LE(value, offset)
  }

  result(): Buffer {
    return this.buffer.subarray(0, this.offset)
  }
}

function writeValue(writer: Writer, type: string, value: unknown): void {
  switch (type[0]) {
    case 'y':
      return writer.fixed(1, 1, (b, o) => b.writeUInt8(Number(value), o))
    case 'b':
      if (typeof value !== 'boolean') {
        throw new TypeError('Expected a D-Bus boolean value')
      }
      return writer.fixed(4, 4, (b, o) => b.writeUInt32LE(value ? 1 : 0, o))
    case 'n':
      return writer.fixed(2, 2, (b, o) => b.writeInt16LE(Number(value), o))
    case 'q':
      return writer.fixed(2, 2, (b, o) => b.writeUInt16LE(Number(value), o))
    case 'i':
      return writer.fixed(4, 4, (b, o) => b.writeInt32LE(Number(value), o))
    case 'u':
    case 'h':
      return writer.fixed(4, 4, (b, o) => b.writeUInt32LE(Number(value), o))
    case 'x':
      return writer.fixed(8, 8, (b, o) => b.writeBigInt64LE(toBigInt(value), o))
    case 't':
      return writer.fixed(8, 8, (b, o) => b.writeBigUInt64LE(toBigInt(value), o))
    case 'd':
      return writer.fixed(8, 8, (b, o) => b.writeDoubleLE(Number(value), o))
    case 's':
    case 'o': {
      const bytes = Buffer.from(String(value), 'utf8')
      writer.fixed(4, 4, (b, o) => b.writeUInt32LE(bytes.length, o))
      writer.raw(bytes)
      return writer.raw(Buffer.from([0]))
    }
    case 'g': {
      const bytes = Buffer.from(String(value), 'utf8')
      if (bytes.length > 255) {
        throw new Error('D-Bus signatures are limited to 255 bytes')
      }
      writer.raw(Buffer.from([bytes.length]))
      writer.raw(bytes)
      return writer.raw(Buffer.from([0]))
    }
    case 'v': {
      const [rawSignature, inner] = dbusArray(value)
      const signature = dbusString(rawSignature)
      if (splitSignature(signature).length !== 1) {
        throw new Error(`D-Bus variant needs one complete type, got ${signature}`)
      }
      writeValue(writer, 'g', signature)
      return writeValue(writer, signature, inner)
    }
    case 'a': {
      const elementType = type.slice(1)
      writer.align(4)
      const lengthOffset = writer.offset
      writer.fixed(4, 4, (b, o) => b.writeUInt32LE(0, o))
      writer.align(alignmentOf(elementType))
      const start = writer.offset
      if (elementType === 'y') {
        writer.raw(dbusBuffer(value))
      } else if (elementType[0] === '{') {
        const [keyType, valueType] = splitSignature(elementType.slice(1, -1))
        for (const pair of dbusArray(value)) {
          const [key, entry] = dbusArray(pair)
          writer.align(8)
          writeValue(writer, keyType, key)
          writeValue(writer, valueType, entry)
        }
      } else {
        for (const element of dbusArray(value)) {
          writeValue(writer, elementType, element)
        }
      }
      return writer.patchUint32(lengthOffset, writer.offset - start)
    }
    case '(': {
      writer.align(8)
      const fields = dbusArray(value)
      splitSignature(type.slice(1, -1)).forEach((fieldType, index) =>
        writeValue(writer, fieldType, fields[index])
      )
      return
    }
    default:
      throw new Error(`Unsupported D-Bus type: ${type}`)
  }
}

export function encodeDbusMessage(message: Omit<DbusMessage, 'sender'>): Buffer {
  const bodyWriter = new Writer()
  const bodyTypes = splitSignature(message.signature)
  if (bodyTypes.length !== message.body.length) {
    throw new Error(`D-Bus body has ${message.body.length} values for ${message.signature}`)
  }
  bodyTypes.forEach((type, index) => writeValue(bodyWriter, type, message.body[index]))
  const body = bodyWriter.result()

  const fields: [number, [string, unknown]][] = []
  for (const [name, code, type] of HEADER_FIELDS) {
    const value = name === 'sender' ? undefined : message[name]
    if (value !== undefined && value !== '') {
      fields.push([code, [type, value]])
    }
  }
  const header = new Writer()
  header.raw(Buffer.from([0x6c, message.type, message.flags, 1]))
  writeValue(header, 'u', body.length)
  writeValue(header, 'u', message.serial)
  writeValue(header, 'a(yv)', fields)
  header.align(8)
  return Buffer.concat([header.result(), body])
}
