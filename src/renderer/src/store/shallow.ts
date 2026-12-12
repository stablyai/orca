import { useCallback, useRef } from 'react'
import { shallow as zustandShallow } from 'zustand/vanilla/shallow'

function shallowPlainObjects(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  let countA = 0
  for (const key in a) {
    if (!Object.hasOwn(a, key)) {
      continue
    }
    countA += 1
    if (!Object.hasOwn(b, key) || !Object.is(a[key], b[key])) {
      return false
    }
  }
  let countB = 0
  for (const key in b) {
    if (Object.hasOwn(b, key)) {
      countB += 1
    }
  }
  return countA === countB
}

/** Zero-allocation shallow equality for plain objects, arrays, Maps and Sets (avoids zustand/vanilla/shallow's per-call Map allocations). */
export function shallow<T>(valueA: T, valueB: T): boolean {
  if (Object.is(valueA, valueB)) {
    return true
  }
  if (
    typeof valueA !== 'object' ||
    valueA === null ||
    typeof valueB !== 'object' ||
    valueB === null
  ) {
    return false
  }
  const protoA = Object.getPrototypeOf(valueA)
  if (protoA !== Object.getPrototypeOf(valueB)) {
    return false
  }
  if (protoA === Object.prototype || protoA === null) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null/Object.prototype guard guarantees plain records.
    return shallowPlainObjects(valueA as Record<string, unknown>, valueB as Record<string, unknown>)
  }
  if (Array.isArray(valueA) && Array.isArray(valueB)) {
    const len = valueA.length
    if (len !== valueB.length) {
      return false
    }
    for (let i = 0; i < len; i += 1) {
      if (!Object.is(valueA[i], valueB[i])) {
        return false
      }
    }
    return true
  }
  if (valueA instanceof Map && valueB instanceof Map) {
    if (valueA.size !== valueB.size) {
      return false
    }
    for (const [key, val] of valueA) {
      if (!valueB.has(key) || !Object.is(val, valueB.get(key))) {
        return false
      }
    }
    return true
  }
  if (valueA instanceof Set && valueB instanceof Set) {
    if (valueA.size !== valueB.size) {
      return false
    }
    for (const val of valueA) {
      if (!valueB.has(val)) {
        return false
      }
    }
    return true
  }
  return zustandShallow(valueA, valueB)
}

/** Stable-callback shallow selector wrapper so React Compiler-memoized selectors keep a stable getSnapshot in useSyncExternalStore. */
export function useShallow<S, U>(selector: (state: S) => U): (state: S) => U {
  const prev = useRef<U | undefined>(undefined)
  return useCallback(
    (state: S) => {
      const next = selector(state)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: when shallow(prev.current, next) is true, prev.current already holds a U (or both are undefined).
      return shallow(prev.current, next) ? (prev.current as U) : (prev.current = next)
    },
    [selector]
  )
}
