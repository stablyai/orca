type Field = number | Uint8Array
export type Fields = Map<number, Field[]>
const decoder = new TextDecoder()

export function fields(bytes?: Uint8Array): Fields {
  const result: Fields = new Map()
  if (!bytes) {
    return result
  }
  let offset = 0
  function varint(data: Uint8Array): number {
    let value = 0
    for (let index = 0; index < 10 && offset < data.length; index++) {
      const byte = data[offset++]!
      if (index === 9 && byte > 1) {
        break
      }
      value += (byte & 127) * 2 ** (index * 7)
      if (byte < 128) {
        return value
      }
    }
    return Number.NaN
  }
  while (offset < bytes.length) {
    const tag = varint(bytes)
    if (!Number.isSafeInteger(tag) || tag < 8 || tag > 0xffffffff) {
      throw new Error('Invalid Antigravity metadata tag')
    }
    const field = Math.floor(tag / 8)
    const wire = tag % 8
    let value: Field
    if (wire === 0) {
      value = varint(bytes)
      if (!Number.isFinite(value)) {
        throw new Error('Invalid Antigravity metadata varint')
      }
    } else {
      const size = wire === 2 ? varint(bytes) : wire === 1 ? 8 : wire === 5 ? 4 : Number.NaN
      if (!Number.isSafeInteger(size) || size > bytes.length - offset) {
        throw new Error('Invalid Antigravity metadata length or wire type')
      }
      const start = offset
      offset += size
      if (wire !== 2) {
        continue
      }
      value = bytes.subarray(start, offset)
    }
    const bucket = result.get(field)
    if (bucket) {
      bucket.push(value)
    } else {
      result.set(field, [value])
    }
  }
  return result
}

export function numberAt(message: Fields, key: number): number {
  const value = message.get(key)?.[0]
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : 0
}

export function bytesAt(message: Fields, key: number): Uint8Array | undefined {
  const value = message.get(key)?.[0]
  return value instanceof Uint8Array ? value : undefined
}

export function textAt(message: Fields, key: number): string | null {
  const value = bytesAt(message, key)
  return value && value.length <= 512 ? decoder.decode(value).trim() || null : null
}

export function child(message: Fields, key: number): Fields {
  return fields(bytesAt(message, key))
}
