/** Charge the entire retained graph, including nested tool data and roster keys, stopping once past `maxBytes`. */
export function retainedGraphBytes(root: object, maxBytes: number): number {
  const seen = new WeakSet<object>()
  const pending: unknown[] = [root]
  let bytes = 0
  while (pending.length > 0 && bytes <= maxBytes) {
    const value = pending.pop()
    bytes += 8
    if (typeof value === 'string') {
      bytes += value.length * 2 + 16
    } else if (value !== null && typeof value === 'object' && !seen.has(value)) {
      seen.add(value)
      bytes += 48
      if (ArrayBuffer.isView(value)) {
        pending.push(value.buffer)
      } else if (value instanceof ArrayBuffer) {
        bytes += value.byteLength
      } else if (value instanceof Map) {
        for (const [key, entry] of value) {
          bytes += 16
          pending.push(key, entry)
        }
      } else if (Array.isArray(value) || value instanceof Set) {
        for (const entry of value) {
          pending.push(entry)
        }
      } else {
        for (const [key, entry] of Object.entries(value)) {
          bytes += key.length * 2
          pending.push(entry)
        }
      }
    }
  }
  return bytes
}
