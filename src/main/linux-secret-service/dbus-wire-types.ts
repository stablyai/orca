// Minimal D-Bus wire codec (spec: https://dbus.freedesktop.org/doc/dbus-specification.html#message-protocol).
// Values: y/n/q/i/u/d are numbers, x/t bigints, b booleans, s/o/g strings, ay a Buffer, other arrays JS
// arrays, dicts arrays of [key, value], structs arrays, and variants [signature, value] (written) or the bare value (read).

export type DbusMessageType = 1 | 2 | 3 | 4

export type DbusMessage = {
  type: DbusMessageType
  flags: number
  serial: number
  path?: string
  interface?: string
  member?: string
  errorName?: string
  replySerial?: number
  destination?: string
  sender?: string
  signature: string
  body: unknown[]
}

export const DBUS_NO_AUTO_START = 0x2

export const HEADER_FIELDS = [
  ['path', 1, 'o'],
  ['interface', 2, 's'],
  ['member', 3, 's'],
  ['errorName', 4, 's'],
  ['replySerial', 5, 'u'],
  ['destination', 6, 's'],
  ['sender', 7, 's'],
  ['signature', 8, 'g']
] as const

export function alignmentOf(type: string): number {
  switch (type[0]) {
    case 'y':
    case 'g':
    case 'v':
      return 1
    case 'n':
    case 'q':
      return 2
    case 'x':
    case 't':
    case 'd':
    case '(':
    case '{':
      return 8
    default:
      return 4
  }
}

/** Length of the single complete type that starts at `start`. */
function completeTypeLength(signature: string, start: number): number {
  const first = signature[start]
  if (first === 'a') {
    return 1 + completeTypeLength(signature, start + 1)
  }
  if (first === '(' || first === '{') {
    const close = first === '(' ? ')' : '}'
    let index = start + 1
    while (signature[index] !== close) {
      if (index >= signature.length) {
        throw new Error(`Unterminated D-Bus signature: ${signature}`)
      }
      index += completeTypeLength(signature, index)
    }
    // Empty structs are invalid and would let an array decode forever without advancing.
    if (index === start + 1) {
      throw new Error(`Empty D-Bus struct in signature: ${signature}`)
    }
    // A dict entry is a basic key type and exactly one value type, and only appears in an array.
    if (
      first === '{' &&
      (signature[start - 1] !== 'a' ||
        !'ybnqiuxtdsogh'.includes(signature[start + 1]) ||
        start + 2 + completeTypeLength(signature, start + 2) !== index)
    ) {
      throw new Error(`Invalid D-Bus dict entry in signature: ${signature}`)
    }
    return index + 1 - start
  }
  if (!first || !'ybnqiuxtdsogvh'.includes(first)) {
    throw new Error(`Unsupported D-Bus signature: ${signature}`)
  }
  return 1
}

export function splitSignature(signature: string): string[] {
  const types: string[] = []
  for (let index = 0; index < signature.length;) {
    const length = completeTypeLength(signature, index)
    types.push(signature.slice(index, index + length))
    index += length
  }
  return types
}

// Runtime checks for values crossing the bus, so a malformed message fails loudly instead of mis-encoding.
export function dbusArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError('Expected a D-Bus array or struct value')
  }
  return value
}

export function dbusString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new TypeError('Expected a D-Bus string value')
  }
  return value
}

export function dbusNumber(value: unknown): number {
  if (typeof value !== 'number') {
    throw new TypeError('Expected a D-Bus number value')
  }
  return value
}

export function dbusBuffer(value: unknown): Buffer {
  if (!(value instanceof Uint8Array)) {
    throw new TypeError('Expected a D-Bus byte array value')
  }
  return Buffer.from(value)
}

export function dbusStringArray(value: unknown): string[] {
  return dbusArray(value).map(dbusString)
}
