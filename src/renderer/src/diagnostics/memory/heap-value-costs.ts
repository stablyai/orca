/** Rough V8 costs. Census reports are read as absolute MB, so these aim within about 2x of the heap. */
const BYTES_STRING_BASE = 16
// Ids, paths and hashes are Latin-1, which V8 stores one byte per character.
const BYTES_PER_CHAR = 1
// Numbers sit in their slot; true, false, null and undefined are shared singletons.
const BYTES_IN_SLOT = 0
const BYTES_FUNCTION = 64
export const BYTES_OBJECT_BASE = 16
export const BYTES_SLOT = 8
export const BYTES_HASH_ENTRY = 24

/** Bytes of a value with nothing to walk into; null for a collection or object. */
export function leafBytes(value: unknown): number | null {
  switch (typeof value) {
    case 'string':
      return BYTES_STRING_BASE + value.length * BYTES_PER_CHAR
    case 'function':
      return BYTES_FUNCTION
    case 'object':
      break
    case 'number':
    case 'bigint':
    case 'boolean':
    case 'symbol':
    case 'undefined':
      return BYTES_IN_SLOT
  }
  if (value === null) {
    return BYTES_IN_SLOT
  }
  return ArrayBuffer.isView(value) ? BYTES_OBJECT_BASE + value.byteLength : null
}

/** An array, Map or Set's own table, readable in O(1); null for any other value. */
export function collectionTableBytes(value: unknown): number | null {
  if (Array.isArray(value)) {
    return BYTES_OBJECT_BASE + value.length * BYTES_SLOT
  }
  if (value instanceof Map || value instanceof Set) {
    return BYTES_OBJECT_BASE + value.size * BYTES_HASH_ENTRY
  }
  return null
}
