export type ProtobufFieldValue = number | Uint8Array
export type ProtobufFieldMap = Map<number, ProtobufFieldValue[]>

/** Minimal read-only wire reader for Antigravity SQLite protobuf blobs. */
export function readProtobufFields(
  bytes: Uint8Array | Buffer | null | undefined
): ProtobufFieldMap {
  const data = bytes ? Buffer.from(bytes) : Buffer.alloc(0)
  const result: ProtobufFieldMap = new Map()
  let offset = 0

  const readVarint = (): bigint => {
    let value = 0n
    for (let shift = 0n; shift < 70n && offset < data.length; shift += 7n) {
      const byte = data[offset++]
      value |= BigInt(byte & 127) << shift
      if (!(byte & 128)) {
        return value
      }
    }
    throw new Error('Invalid protobuf varint')
  }

  while (offset < data.length) {
    const key = Number(readVarint())
    const fieldNumber = key >>> 3
    const wireType = key & 7
    if (!fieldNumber) {
      throw new Error('Invalid protobuf field number')
    }
    let value: ProtobufFieldValue
    if (wireType === 0) {
      value = Number(BigInt.asIntN(64, readVarint()))
    } else if (wireType === 1 || wireType === 2 || wireType === 5) {
      const length = wireType === 2 ? Number(readVarint()) : wireType === 1 ? 8 : 4
      if (length < 0 || offset + length > data.length) {
        throw new Error('Truncated protobuf payload')
      }
      value = data.subarray(offset, offset + length)
      offset += length
    } else {
      throw new Error('Unsupported protobuf wire type')
    }
    const bucket = result.get(fieldNumber)
    if (bucket) {
      bucket.push(value)
    } else {
      result.set(fieldNumber, [value])
    }
  }
  return result
}

export function firstProtobufNumber(
  map: ProtobufFieldMap,
  fieldNumber: number,
  fallback = 0
): number {
  const value = map.get(fieldNumber)?.[0]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function firstProtobufBytes(map: ProtobufFieldMap, fieldNumber: number): Uint8Array | null {
  const value = map.get(fieldNumber)?.[0]
  return value instanceof Uint8Array ? value : null
}

export function nestedProtobufFields(map: ProtobufFieldMap, fieldNumber: number): ProtobufFieldMap {
  return readProtobufFields(firstProtobufBytes(map, fieldNumber))
}

export function firstProtobufString(map: ProtobufFieldMap, fieldNumber: number): string {
  const bytes = firstProtobufBytes(map, fieldNumber)
  return bytes ? Buffer.from(bytes).toString('utf8') : ''
}
