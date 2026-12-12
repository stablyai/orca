type Field = number | Uint8Array | 'fixed'
export type Fields = Map<number, Field[]>
const decoder = new TextDecoder()

function varint(data: Uint8Array, cursor: { offset: number }): number {
  let value = 0
  for (let index = 0; index < 10 && cursor.offset < data.length; index++) {
    const byte = data[cursor.offset++]!
    if (index === 9 && byte > 1) {
      break
    }
    value += (byte & 127) * 2 ** (index * 7)
    if (byte < 128) {
      return value
    }
  }
  throw new Error('Invalid Antigravity metadata varint')
}

export function fields(bytes?: Uint8Array): Fields {
  const result: Fields = new Map()
  if (!bytes) {
    return result
  }
  const cursor = { offset: 0 }
  while (cursor.offset < bytes.length) {
    const tag = varint(bytes, cursor)
    if (!Number.isSafeInteger(tag) || tag < 8 || tag > 0xffffffff) {
      throw new Error('Invalid Antigravity metadata tag')
    }
    const field = Math.floor(tag / 8)
    const wire = tag % 8
    let value: Field
    if (wire === 0) {
      value = varint(bytes, cursor)
    } else {
      const size = wire === 2 ? varint(bytes, cursor) : wire === 1 ? 8 : wire === 5 ? 4 : Number.NaN
      if (!Number.isSafeInteger(size) || size > bytes.length - cursor.offset) {
        throw new Error('Invalid Antigravity metadata length or wire type')
      }
      const start = cursor.offset
      cursor.offset += size
      // Reject unsupported wire types only when the decoder consumes that field.
      value = wire === 2 ? bytes.subarray(start, cursor.offset) : 'fixed'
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

export function repeatedNumbers(message: Fields, key: number): number[] {
  const numbers: number[] = []
  for (const field of message.get(key) ?? []) {
    if (field === 'fixed') {
      throw new Error('Invalid Antigravity step index wire type')
    }
    if (typeof field === 'number') {
      numbers.push(field)
    } else {
      const cursor = { offset: 0 }
      while (cursor.offset < field.length) {
        numbers.push(varint(field, cursor))
      }
    }
  }
  if (!numbers.every(Number.isSafeInteger)) {
    throw new Error('Invalid Antigravity step index')
  }
  return numbers
}

export function numberAt(message: Fields, key: number): number {
  const values = message.get(key) ?? []
  if (!values.every((value) => typeof value === 'number') || !values.every(Number.isSafeInteger)) {
    throw new Error('Invalid Antigravity numeric field')
  }
  return values[0] ?? 0
}

export function repeatedBytes(message: Fields, key: number): Uint8Array[] {
  const values = message.get(key) ?? []
  if (!values.every((value) => value instanceof Uint8Array)) {
    throw new Error('Invalid Antigravity binary field')
  }
  return values
}

export function textAt(message: Fields, key: number): string | null {
  const value = repeatedBytes(message, key)[0]
  return value && value.length <= 512 ? decoder.decode(value).trim() || null : null
}

export function child(message: Fields, key: number): Fields {
  return fields(repeatedBytes(message, key)[0])
}
