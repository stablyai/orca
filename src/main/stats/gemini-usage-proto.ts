type Field = number | Uint8Array

export function readProto(data: Uint8Array): Map<number, Field[]> {
  let offset = 0
  function readVarint(): number {
    let value = 0
    for (let i = 0; i < 10 && offset < data.length; i++) {
      const byte = data[offset++]
      value += (byte & 0x7f) * 2 ** (i * 7)
      if (byte < 0x80) {
        return value
      }
    }
    throw new Error('Invalid Antigravity protobuf varint')
  }

  const values = new Map<number, Field[]>()
  while (offset < data.length) {
    const key = readVarint()
    const id = Math.floor(key / 8)
    const wire = key % 8
    if (!id) {
      throw new Error('Missing Antigravity protobuf field number')
    }
    let value: Field
    if (wire === 0) {
      value = readVarint()
    } else {
      const length = wire === 2 ? readVarint() : wire === 1 ? 8 : wire === 5 ? 4 : -1
      if (length < 0 || length > data.length - offset) {
        throw new Error('Invalid Antigravity protobuf field')
      }
      if (wire !== 2) {
        offset += length
        continue
      }
      value = data.subarray(offset, offset + length)
      offset += length
    }
    const fields = values.get(id)
    if (fields) {
      fields.push(value)
    } else {
      values.set(id, [value])
    }
  }
  return values
}

export function protoNumber(fields: Map<number, Field[]>, id: number): number {
  const value = fields.get(id)?.[0]
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : 0
}

export function protoBytes(fields: Map<number, Field[]>, id: number): Uint8Array | undefined {
  const value = fields.get(id)?.[0]
  return value instanceof Uint8Array ? value : undefined
}
