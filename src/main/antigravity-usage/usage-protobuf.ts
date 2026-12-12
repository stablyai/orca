type Field = number | Uint8Array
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
      if (wire !== 2) {
        continue
      }
      value = bytes.subarray(start, cursor.offset)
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
  const value = message.get(key)?.[0] ?? 0
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error('Invalid Antigravity numeric field')
  }
  return value
}

function bytesAt(message: Fields, key: number): Uint8Array | undefined {
  const value = message.get(key)?.[0]
  if (typeof value === 'number') {
    throw new Error('Invalid Antigravity binary field')
  }
  return value
}

export function textAt(message: Fields, key: number): string | null {
  const value = bytesAt(message, key)
  return value && value.length <= 512 ? decoder.decode(value).trim() || null : null
}

export function child(message: Fields, key: number): Fields {
  return fields(bytesAt(message, key))
}
