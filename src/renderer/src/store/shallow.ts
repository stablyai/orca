import { useCallback, useRef } from 'react'
import { shallow as zustandShallow } from 'zustand/vanilla/shallow'

// `for...in` with Object.hasOwn stays on V8's fast path; propertyIsEnumerable does not.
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
      if (!Object.hasOwn(a, key)) {
        return false
      }
      countB += 1
    }
  }
  return countA === countB
}

function hasOwnMethodOverride(obj: object, keys: readonly (string | symbol)[]): boolean {
  for (let i = 0; i < keys.length; i += 1) {
    if (Object.hasOwn(obj, keys[i])) {
      return true
    }
  }
  return false
}

const ARRAY_OVERRIDE_KEYS: readonly (string | symbol)[] = ['entries']
const MAP_OVERRIDE_KEYS: readonly (string | symbol)[] = [
  'entries',
  'has',
  'get',
  'size',
  Symbol.iterator
]
const SET_OVERRIDE_KEYS: readonly (string | symbol)[] = ['entries', 'has', 'size', Symbol.iterator]

/** Zero-allocation shallow equality for plain objects, standard arrays, Maps and Sets (avoids zustand/vanilla/shallow's per-call Map allocations while preserving exact parity). */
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
  if (Symbol.iterator in valueA && Symbol.iterator in valueB) {
    if (
      protoA === Array.prototype &&
      Array.isArray(valueA) &&
      Array.isArray(valueB) &&
      !hasOwnMethodOverride(valueA, ARRAY_OVERRIDE_KEYS) &&
      !hasOwnMethodOverride(valueB, ARRAY_OVERRIDE_KEYS)
    ) {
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
    if (
      protoA === Map.prototype &&
      valueA instanceof Map &&
      valueB instanceof Map &&
      !hasOwnMethodOverride(valueA, MAP_OVERRIDE_KEYS) &&
      !hasOwnMethodOverride(valueB, MAP_OVERRIDE_KEYS)
    ) {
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
    if (
      protoA === Set.prototype &&
      valueA instanceof Set &&
      valueB instanceof Set &&
      !hasOwnMethodOverride(valueA, SET_OVERRIDE_KEYS) &&
      !hasOwnMethodOverride(valueB, SET_OVERRIDE_KEYS)
    ) {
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
  if (protoA === Object.prototype || protoA === null) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null/Object.prototype non-iterable guard guarantees plain records.
    return shallowPlainObjects(valueA as Record<string, unknown>, valueB as Record<string, unknown>)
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
