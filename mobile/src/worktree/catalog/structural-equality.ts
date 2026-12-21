// Pre-route web bundle targets iOS 15.1, which predates Object.hasOwn (iOS 15.4).
const hasOwnKey = Object.prototype.hasOwnProperty

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Why: polls re-parse rows into fresh objects, so lists and rows compare by value to skip renders.
// Avoid Object.entries/Map allocations per node so 2,000+ worktree polls don't trigger Hermes GC pauses.
export function areStructurallyEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false
    }
    for (let index = 0; index < a.length; index += 1) {
      if (!areStructurallyEqual(a[index], b[index])) {
        return false
      }
    }
    return true
  }
  if (!isRecord(a) || !isRecord(b)) {
    return false
  }
  const leftKeys = Object.keys(a)
  if (leftKeys.length !== Object.keys(b).length) {
    return false
  }
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index]!
    if (!hasOwnKey.call(b, key) || !areStructurallyEqual(a[key], b[key])) {
      return false
    }
  }
  return true
}
