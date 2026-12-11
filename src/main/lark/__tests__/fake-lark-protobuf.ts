// Minimal protobuf encoder/decoder for Feishu/Lark's pbbp2.Frame WebSocket wire format.

export type FakeLarkHeader = { key: string; value: string }

export type FakeLarkFrame = {
  seqId: number
  logId: number
  service: number
  method: number
  headers: FakeLarkHeader[]
  payloadEncoding?: string
  payloadType?: string
  payload?: Buffer
  logIdNew?: string
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = []
  let v = Math.max(0, Math.floor(value))
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80)
    v = Math.floor(v / 128)
  }
  bytes.push(v & 0x7f)
  return Buffer.from(bytes)
}

function encodeFieldVarint(fieldNumber: number, value: number): Buffer {
  return Buffer.concat([encodeVarint((fieldNumber << 3) | 0), encodeVarint(value)])
}

function encodeFieldBytes(fieldNumber: number, data: Buffer): Buffer {
  return Buffer.concat([encodeVarint((fieldNumber << 3) | 2), encodeVarint(data.length), data])
}

function encodeHeader(header: FakeLarkHeader): Buffer {
  return Buffer.concat([
    encodeFieldBytes(1, Buffer.from(header.key, 'utf-8')),
    encodeFieldBytes(2, Buffer.from(header.value, 'utf-8'))
  ])
}

export function encodePbbp2Frame(frame: FakeLarkFrame): Buffer {
  const parts: Buffer[] = [
    encodeFieldVarint(1, frame.seqId),
    encodeFieldVarint(2, frame.logId),
    encodeFieldVarint(3, frame.service),
    encodeFieldVarint(4, frame.method)
  ]
  for (const header of frame.headers) {
    parts.push(encodeFieldBytes(5, encodeHeader(header)))
  }
  if (frame.payloadEncoding !== undefined) {
    parts.push(encodeFieldBytes(6, Buffer.from(frame.payloadEncoding, 'utf-8')))
  }
  if (frame.payloadType !== undefined) {
    parts.push(encodeFieldBytes(7, Buffer.from(frame.payloadType, 'utf-8')))
  }
  if (frame.payload !== undefined) {
    parts.push(encodeFieldBytes(8, frame.payload))
  }
  if (frame.logIdNew !== undefined) {
    parts.push(encodeFieldBytes(9, Buffer.from(frame.logIdNew, 'utf-8')))
  }
  return Buffer.concat(parts)
}

function readVarint(buf: Buffer, offset: number): { value: number; next: number } {
  let result = 0
  let multiplier = 1
  let pos = offset
  while (pos < buf.length) {
    const byte = buf[pos]!
    pos += 1
    result += (byte & 0x7f) * multiplier
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos }
    }
    multiplier *= 128
  }
  return { value: result, next: pos }
}

function decodeHeader(buf: Buffer): FakeLarkHeader {
  let key = ''
  let value = ''
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const field = tag.value >>> 3
    const wire = tag.value & 7
    if (wire === 2) {
      const len = readVarint(buf, pos)
      const slice = buf.subarray(len.next, len.next + len.value).toString('utf-8')
      pos = len.next + len.value
      if (field === 1) {
        key = slice
      } else if (field === 2) {
        value = slice
      }
    } else if (wire === 0) {
      pos = readVarint(buf, pos).next
    } else {
      break
    }
  }
  return { key, value }
}

export function decodePbbp2Frame(buf: Buffer): FakeLarkFrame {
  const frame: FakeLarkFrame = { seqId: 0, logId: 0, service: 0, method: 0, headers: [] }
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const field = tag.value >>> 3
    const wire = tag.value & 7
    if (wire === 0) {
      const v = readVarint(buf, pos)
      pos = v.next
      if (field === 1) {
        frame.seqId = v.value
      } else if (field === 2) {
        frame.logId = v.value
      } else if (field === 3) {
        frame.service = v.value
      } else if (field === 4) {
        frame.method = v.value
      }
    } else if (wire === 2) {
      const len = readVarint(buf, pos)
      const slice = buf.subarray(len.next, len.next + len.value)
      pos = len.next + len.value
      if (field === 5) {
        frame.headers.push(decodeHeader(slice))
      } else if (field === 6) {
        frame.payloadEncoding = slice.toString('utf-8')
      } else if (field === 7) {
        frame.payloadType = slice.toString('utf-8')
      } else if (field === 8) {
        frame.payload = Buffer.from(slice)
      } else if (field === 9) {
        frame.logIdNew = slice.toString('utf-8')
      }
    } else {
      break
    }
  }
  return frame
}
