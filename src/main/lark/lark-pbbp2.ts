// Protobuf wire codec for Feishu/Lark pbbp2.Header (lib/index.js:101512-101631) and pbbp2.Frame (101739-101969).
const MAX_UINT64 = 0xffff_ffff_ffff_ffffn
const MAX_UINT32 = 0xffff_ffff
const MIN_INT32 = -0x8000_0000
const MAX_INT32 = 0x7fff_ffff
const WIRE = { VARINT: 0, FIXED64: 1, BYTES: 2, FIXED32: 5 } as const

export type Pbbp2Header = { key: string; value: string }

export type Pbbp2Frame = {
  seqId: bigint
  logId: bigint
  service: number
  method: number
  headers: Pbbp2Header[]
  payloadEncoding?: string
  payloadType?: string
  payload?: Buffer
  logIdNew?: string
}

export class Pbbp2DecodeError extends Error {
  override readonly name = 'Pbbp2DecodeError'
}

function encodeVarint64(value: bigint): Buffer {
  if (value < 0n || value > MAX_UINT64) {
    throw new RangeError(`uint64 out of range: ${value.toString()}`)
  }
  const bytes: number[] = []
  let v = value
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  bytes.push(Number(v))
  return Buffer.from(bytes)
}

function encodeInt(value: number, min: number, max: number, label: string): Buffer {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} out of range: ${value}`)
  }
  // Negative protobuf int32 values are sign-extended to 64-bit two's-complement varints.
  return encodeVarint64(value < 0 ? BigInt.asUintN(64, BigInt(value)) : BigInt(value))
}

const tagBuf = (field: number, wire: number): Buffer =>
  encodeInt((field << 3) | wire, 0, MAX_UINT32, 'uint32')
const bytesField = (field: number, data: Uint8Array): Buffer =>
  Buffer.concat([
    tagBuf(field, WIRE.BYTES),
    encodeInt(data.byteLength, 0, MAX_UINT32, 'uint32'),
    data
  ])
const strField = (field: number, value: string): Buffer =>
  bytesField(field, Buffer.from(value, 'utf-8'))

export function encodePbbp2Frame(frame: Pbbp2Frame): Buffer {
  const parts: Buffer[] = [
    tagBuf(1, WIRE.VARINT),
    encodeVarint64(frame.seqId),
    tagBuf(2, WIRE.VARINT),
    encodeVarint64(frame.logId),
    tagBuf(3, WIRE.VARINT),
    encodeInt(frame.service, MIN_INT32, MAX_INT32, 'int32'),
    tagBuf(4, WIRE.VARINT),
    encodeInt(frame.method, MIN_INT32, MAX_INT32, 'int32'),
    ...frame.headers.map((h) =>
      bytesField(5, Buffer.concat([strField(1, h.key), strField(2, h.value)]))
    ),
    ...(frame.payloadEncoding !== undefined ? [strField(6, frame.payloadEncoding)] : []),
    ...(frame.payloadType !== undefined ? [strField(7, frame.payloadType)] : []),
    ...(frame.payload !== undefined ? [bytesField(8, frame.payload)] : []),
    ...(frame.logIdNew !== undefined ? [strField(9, frame.logIdNew)] : [])
  ]
  return Buffer.concat(parts)
}

function readVarint64(buf: Uint8Array, pos: number, end: number): { value: bigint; next: number } {
  let result = 0n
  let shift = 0n
  while (pos < end) {
    const byte = buf[pos++]!
    if (shift === 63n && byte > 1) {
      throw new Pbbp2DecodeError('varint exceeds 64 bits')
    }
    result |= BigInt(byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos }
    }
    shift += 7n
    if (shift > 63n) {
      throw new Pbbp2DecodeError('varint exceeds 10 bytes')
    }
  }
  throw new Pbbp2DecodeError('truncated varint')
}

function readTag(buf: Uint8Array, pos: number, end: number) {
  const raw = readVarint64(buf, pos, end)
  if (raw.value === 0n || raw.value > BigInt(MAX_UINT32)) {
    throw new Pbbp2DecodeError(`invalid field tag: ${raw.value.toString()}`)
  }
  const tag = Number(raw.value)
  const field = tag >>> 3
  if (field === 0) {
    throw new Pbbp2DecodeError('field number 0 is invalid')
  }
  return { field, wire: tag & 7, next: raw.next }
}

function readBytes(buf: Uint8Array, pos: number, end: number): { slice: Buffer; next: number } {
  const len = readVarint64(buf, pos, end)
  if (len.value > BigInt(end - len.next)) {
    throw new Pbbp2DecodeError('length-delimited field exceeds frame bounds')
  }
  const size = Number(len.value)
  return { slice: Buffer.from(buf.buffer, buf.byteOffset + len.next, size), next: len.next + size }
}

function skipField(buf: Uint8Array, pos: number, end: number, wire: number): number {
  if (wire === WIRE.VARINT) {
    return readVarint64(buf, pos, end).next
  }
  if (wire === WIRE.FIXED64 || wire === WIRE.FIXED32) {
    const size = wire === WIRE.FIXED64 ? 8 : 4
    if (pos + size > end) {
      throw new Pbbp2DecodeError(`truncated ${size * 8}-bit fixed field`)
    }
    return pos + size
  }
  if (wire === WIRE.BYTES) {
    return readBytes(buf, pos, end).next
  }
  throw new Pbbp2DecodeError(`unsupported wire type: ${wire}`)
}

function expectWire(field: number, actual: number, expected: number): void {
  if (actual !== expected) {
    throw new Pbbp2DecodeError(`unexpected wire type ${actual} for field ${field}`)
  }
}

function decodeHeader(buf: Uint8Array): Pbbp2Header {
  let key = ''
  let value = ''
  let seen = 0
  for (let pos = 0; pos < buf.byteLength;) {
    const tag = readTag(buf, pos, buf.byteLength)
    pos = tag.next
    if (tag.field === 1 || tag.field === 2) {
      expectWire(tag.field, tag.wire, WIRE.BYTES)
      const data = readBytes(buf, pos, buf.byteLength)
      pos = data.next
      if (tag.field === 1) {
        key = data.slice.toString('utf-8')
      } else {
        value = data.slice.toString('utf-8')
      }
      seen |= tag.field
    } else {
      pos = skipField(buf, pos, buf.byteLength, tag.wire)
    }
  }
  if ((seen & 3) !== 3) {
    throw new Pbbp2DecodeError(
      (seen & 1) === 0 ? "missing required Header 'key'" : "missing required Header 'value'"
    )
  }
  return { key, value }
}

export function decodePbbp2Frame(buf: Uint8Array): Pbbp2Frame {
  const frame: Pbbp2Frame = { seqId: 0n, logId: 0n, service: 0, method: 0, headers: [] }
  let seen = 0
  const end = buf.byteLength
  for (let pos = 0; pos < end;) {
    const tag = readTag(buf, pos, end)
    pos = tag.next
    if (tag.field >= 1 && tag.field <= 4) {
      expectWire(tag.field, tag.wire, WIRE.VARINT)
      const v = readVarint64(buf, pos, end)
      pos = v.next
      seen |= 1 << (tag.field - 1)
      if (tag.field === 1) {
        frame.seqId = v.value
      } else if (tag.field === 2) {
        frame.logId = v.value
      } else if (tag.field === 3) {
        frame.service = Number(BigInt.asIntN(32, v.value))
      } else {
        frame.method = Number(BigInt.asIntN(32, v.value))
      }
    } else if (tag.field >= 5 && tag.field <= 9) {
      expectWire(tag.field, tag.wire, WIRE.BYTES)
      const data = readBytes(buf, pos, end)
      pos = data.next
      if (tag.field === 5) {
        frame.headers.push(decodeHeader(data.slice))
      } else if (tag.field === 6) {
        frame.payloadEncoding = data.slice.toString('utf-8')
      } else if (tag.field === 7) {
        frame.payloadType = data.slice.toString('utf-8')
      } else if (tag.field === 8) {
        frame.payload = Buffer.from(data.slice)
      } else {
        frame.logIdNew = data.slice.toString('utf-8')
      }
    } else {
      pos = skipField(buf, pos, end, tag.wire)
    }
  }
  if ((seen & 0b1111) !== 0b1111) {
    const missing = ['SeqID', 'LogID', 'service', 'method'].filter(
      (_, i) => (seen & (1 << i)) === 0
    )
    throw new Pbbp2DecodeError(`missing required Frame field(s): ${missing.join(', ')}`)
  }
  return frame
}
