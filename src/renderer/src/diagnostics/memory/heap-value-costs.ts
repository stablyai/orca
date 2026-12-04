/** Rough V8 costs. Census reports are read as absolute MB, so these aim within about 2x of the heap. */
export const BYTES_STRING_BASE = 16
// Ids, paths and hashes are Latin-1, which V8 stores one byte per character.
export const BYTES_PER_CHAR = 1
export const BYTES_NUMBER = 8
// true, false, null and undefined are shared singletons; the slot holding them is their cost.
export const BYTES_PRIMITIVE = 0
export const BYTES_FUNCTION = 64
export const BYTES_OBJECT_BASE = 16
export const BYTES_SLOT = 8
export const BYTES_HASH_ENTRY = 24

/** What a value costs before its children: readable in O(1), or null for an object whose size hides in its fields. */
export function shallowBytes(value: unknown): number | null {
  switch (typeof value) {
    case 'string':
      return BYTES_STRING_BASE + value.length * BYTES_PER_CHAR
    case 'number':
      return BYTES_NUMBER
    case 'function':
      return BYTES_FUNCTION
    case 'object':
      break
    case 'bigint':
    case 'boolean':
    case 'symbol':
    case 'undefined':
      return BYTES_PRIMITIVE
  }
  if (value === null) {
    return BYTES_PRIMITIVE
  }
  if (Array.isArray(value)) {
    return BYTES_OBJECT_BASE + value.length * BYTES_SLOT
  }
  if (value instanceof Map || value instanceof Set) {
    return BYTES_OBJECT_BASE + value.size * BYTES_HASH_ENTRY
  }
  if (ArrayBuffer.isView(value)) {
    return BYTES_OBJECT_BASE + value.byteLength
  }
  return null
}
