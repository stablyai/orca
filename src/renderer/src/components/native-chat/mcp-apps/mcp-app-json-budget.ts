// A frame's message arrives structured-cloned, which keeps shared references; JSON writes each
// reference out again, so a few kilobytes of graph could stringify to gigabytes on the UI thread.

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

// Keys JSON leaves out still cost a step each: optional fields left undefined, many per row.
const MAX_OMITTED_KEYS = 4_000_000

/** False once `value`'s JSON is sure to pass `maxChars`. It counts no more than the JSON would
 *  hold and stops at the budget; keys JSON leaves out have a budget of their own, so a shared or
 *  cyclic graph costs a bounded number of steps. */
export function jsonFitsBudget(value: unknown, maxChars: number): boolean {
  let chars = 0
  let omitted = 0
  const maxOmitted = Math.min(maxChars * 4, MAX_OMITTED_KEYS)
  const pending: unknown[] = [value]
  while (pending.length > 0) {
    const next = pending.pop()
    if (typeof next === 'string') {
      chars += next.length + 2
    } else if (Array.isArray(next)) {
      chars += next.length + 1
      for (let i = next.length - 1; i >= 0 && chars <= maxChars; i--) {
        pending.push(next[i])
      }
    } else if (ArrayBuffer.isView(next)) {
      chars += 'length' in next && typeof next.length === 'number' ? next.length * 4 : 2
    } else if (isObject(next)) {
      chars += 2
      for (const key in next) {
        if (chars > maxChars || omitted > maxOmitted) {
          return false
        }
        const child = Object.hasOwn(next, key) ? next[key] : undefined
        // JSON leaves out a key whose value is undefined.
        if (child === undefined) {
          omitted += 1
        } else {
          chars += key.length + 4
          pending.push(child)
        }
      }
    } else {
      chars += 1
    }
    if (chars > maxChars) {
      return false
    }
  }
  return true
}
