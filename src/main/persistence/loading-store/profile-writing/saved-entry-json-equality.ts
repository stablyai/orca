const MAX_WALK_DEPTH = 64

function isWalkableRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  return (
    (prototype === Object.prototype || prototype === null) &&
    !('toJSON' in value && typeof value.toJSON === 'function')
  )
}

function isOmittedMember(value: unknown): boolean {
  return value === undefined || typeof value === 'function' || typeof value === 'symbol'
}

function writesNull(value: unknown): boolean {
  return (
    isOmittedMember(value) ||
    value === null ||
    (typeof value === 'number' && !Number.isFinite(value))
  )
}

function stringifiedEqual(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function membersEqual(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) {
    return true
  }
  if (isOmittedMember(a) || isOmittedMember(b)) {
    // Array slots: JSON writes undefined/function/symbol as null.
    return writesNull(a) && writesNull(b)
  }
  return valuesEqual(a, b, depth)
}

function valuesEqual(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) {
    return true
  }
  const typeA = typeof a
  const typeB = typeof b
  if (typeA === 'number' || typeB === 'number') {
    // JSON writes NaN and ±Infinity as null.
    const jsonA = typeA === 'number' && !Number.isFinite(a) ? null : a
    const jsonB = typeB === 'number' && !Number.isFinite(b) ? null : b
    return jsonA === jsonB
  }
  if (typeA !== 'object' || typeB !== 'object' || a === null || b === null) {
    return false
  }
  if (depth >= MAX_WALK_DEPTH) {
    return stringifiedEqual(a, b)
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return Array.isArray(a) && Array.isArray(b) ? false : stringifiedEqual(a, b)
    }
    for (let index = 0; index < a.length; index++) {
      if (!membersEqual(a[index], b[index], depth + 1)) {
        return false
      }
    }
    return true
  }
  if (!isWalkableRecord(a) || !isWalkableRecord(b)) {
    return stringifiedEqual(a, b)
  }
  const recordA = a
  const recordB = b
  const keysA = Object.keys(recordA)
  const keysB = Object.keys(recordB)
  let indexB = 0
  for (const key of keysA) {
    const valueA = recordA[key]
    if (isOmittedMember(valueA)) {
      continue
    }
    while (indexB < keysB.length && isOmittedMember(recordB[keysB[indexB]!])) {
      indexB += 1
    }
    if (indexB >= keysB.length || keysB[indexB] !== key) {
      return false
    }
    if (!valuesEqual(valueA, recordB[key], depth + 1)) {
      return false
    }
    indexB += 1
  }
  while (indexB < keysB.length && isOmittedMember(recordB[keysB[indexB]!])) {
    indexB += 1
  }
  return indexB === keysB.length
}

/** True exactly when JSON.stringify(a) === JSON.stringify(b), without building either string. */
export function savedEntryJsonEqual(a: unknown, b: unknown): boolean {
  if (isOmittedMember(a) || isOmittedMember(b)) {
    return isOmittedMember(a) && isOmittedMember(b)
  }
  return valuesEqual(a, b, 0)
}
