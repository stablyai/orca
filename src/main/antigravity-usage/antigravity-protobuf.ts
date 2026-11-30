/** Minimal protobuf wire-format reader for Antigravity local conversation databases. */

export type ProtoFieldValue = bigint | Uint8Array
export type ProtoFields = Map<number, ProtoFieldValue[]>

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

export function decodeProtoFields(bytes: Uint8Array): ProtoFields {
  const result: ProtoFields = new Map()
  let offset = 0

  const readVarint = (): bigint | null => {
    let value = 0n
    let shift = 0n
    while (offset < bytes.length && shift < 70n) {
      const byte = bytes[offset++]
      value |= BigInt(byte & 0x7f) << shift
      if ((byte & 0x80) === 0) {
        return value
      }
      shift += 7n
    }
    return null
  }

  while (offset < bytes.length) {
    const tagBig = readVarint()
    if (tagBig === null) {
      break
    }
    const tag = Number(tagBig)
    const fieldNumber = tag >>> 3
    const wireType = tag & 7
    if (fieldNumber <= 0) {
      break
    }

    let value: ProtoFieldValue | undefined
    if (wireType === 0) {
      const varint = readVarint()
      if (varint === null) {
        break
      }
      value = varint
    } else if (wireType === 1) {
      if (offset + 8 > bytes.length) {
        break
      }
      offset += 8
      continue
    } else if (wireType === 2) {
      const lengthBig = readVarint()
      if (lengthBig === null) {
        break
      }
      const length = Number(lengthBig)
      if (!Number.isSafeInteger(length) || length < 0 || offset + length > bytes.length) {
        break
      }
      value = bytes.subarray(offset, offset + length)
      offset += length
    } else if (wireType === 5) {
      if (offset + 4 > bytes.length) {
        break
      }
      offset += 4
      continue
    } else {
      break
    }

    const existing = result.get(fieldNumber)
    if (existing) {
      existing.push(value)
    } else {
      result.set(fieldNumber, [value])
    }
  }

  return result
}

export function protoNumberAt(fields: ProtoFields, key: number): number {
  const value = fields.get(key)?.[0]
  if (typeof value !== 'bigint') {
    return 0
  }
  const asNumber = Number(value)
  return Number.isFinite(asNumber) && asNumber > 0 ? asNumber : 0
}

export function protoBytesAt(fields: ProtoFields, key: number): Uint8Array | undefined {
  const value = fields.get(key)?.[0]
  return value instanceof Uint8Array ? value : undefined
}

export function protoNestedAt(fields: ProtoFields, key: number): ProtoFields {
  const bytes = protoBytesAt(fields, key)
  return bytes ? decodeProtoFields(bytes) : new Map()
}

export function protoTextAt(fields: ProtoFields, key: number): string {
  const bytes = protoBytesAt(fields, key)
  if (!bytes || bytes.length === 0) {
    return ''
  }
  try {
    return UTF8_DECODER.decode(bytes).trim()
  } catch {
    return ''
  }
}

// Maximum finite millisecond timestamp representable by ECMAScript Date (±8.64e15 ms).
const MAX_DATE_MS = 8_640_000_000_000_000

export function protoTimestampMs(fields: ProtoFields): number | null {
  const seconds = protoNumberAt(fields, 1)
  if (seconds <= 0) {
    return null
  }
  const nanos = protoNumberAt(fields, 2)
  const ms = seconds * 1000 + Math.floor(nanos / 1_000_000)
  return Number.isFinite(ms) && ms > 0 && ms <= MAX_DATE_MS ? ms : null
}
