import { useCallback, useRef, useSyncExternalStore } from 'react'
import { useAppStore } from './index'
import type { AppState } from './types'

export type AppStoreKey = keyof AppState

type SingleLiteral<T> = [T] extends [never]
  ? never
  : (T extends unknown ? (k: T) => void : never) extends (k: infer U) => void
    ? [T] extends [U]
      ? T
      : never
    : never

type IsAllSingleLiterals<K extends readonly AppStoreKey[]> = K extends readonly []
  ? true
  : K extends readonly [
        infer Head extends AppStoreKey,
        ...infer Tail extends readonly AppStoreKey[]
      ]
    ? [SingleLiteral<Head>] extends [never]
      ? false
      : IsAllSingleLiterals<Tail>
    : false

/** True only when `K` is a single non-union fixed tuple of exact literal `AppStoreKey`s. */
type IsExactKeyTuple<K extends readonly AppStoreKey[]> = [K] extends [never]
  ? false
  : (K extends unknown ? (k: K) => void : never) extends (k: infer U) => void
    ? [K] extends [U]
      ? IsAllSingleLiterals<K>
      : false
    : false

type SubscribedSlice<K extends readonly AppStoreKey[]> = Readonly<Pick<AppState, K[number]>>

type CachedSlice = {
  readonly keys: readonly AppStoreKey[]
  readonly values: readonly unknown[]
  readonly slice: Readonly<Partial<AppState>>
}

const EMPTY_KEYS: readonly AppStoreKey[] = []
const EMPTY_SLICE: Readonly<Partial<AppState>> = Object.freeze({})
const MAX_KEY_TUPLE_CACHE_ENTRIES = 512
const singleKeyTupleCache = new Map<AppStoreKey, readonly [AppStoreKey]>()
const multiKeyTupleCache = new Map<string, readonly AppStoreKey[]>()

const noopUnsubscribe = (): void => {}
const subscribeToNothing = (): (() => void) => noopUnsubscribe

// Non-hook helpers so React Compiler does not treat Zustand store methods as bare hook references.
const getAppStoreState = (): AppState => useAppStore.getState()
const getInitialAppStoreState = (): AppState =>
  typeof useAppStore.getInitialState === 'function'
    ? useAppStore.getInitialState()
    : useAppStore.getState()
const subscribeAppStoreKeys = (keys: readonly AppStoreKey[], listener: () => void): (() => void) =>
  typeof useAppStore.subscribeKeys === 'function'
    ? useAppStore.subscribeKeys(keys, listener)
    : useAppStore.subscribe(listener)

function getSingleKeyTuple(key: AppStoreKey): readonly [AppStoreKey] {
  let tuple = singleKeyTupleCache.get(key)
  if (!tuple) {
    tuple = [key]
    if (singleKeyTupleCache.size < MAX_KEY_TUPLE_CACHE_ENTRIES) {
      singleKeyTupleCache.set(key, tuple)
    }
  }
  return tuple
}

function canonicalizeKeyList(keys: readonly AppStoreKey[]): readonly AppStoreKey[] {
  if (keys.length === 0) {
    return EMPTY_KEYS
  }
  if (keys.length === 1) {
    return getSingleKeyTuple(keys[0])
  }
  let signature = ''
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    if (key.includes('\0')) {
      return keys
    }
    signature = i === 0 ? key : `${signature}\0${key}`
  }
  const cached = multiKeyTupleCache.get(signature)
  if (cached) {
    return cached
  }
  const snapshot = keys.slice()
  if (multiKeyTupleCache.size < MAX_KEY_TUPLE_CACHE_ENTRIES) {
    multiKeyTupleCache.set(signature, snapshot)
  }
  return snapshot
}

function sameKeyList(a: readonly AppStoreKey[], b: readonly AppStoreKey[]): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

/**
 * Returns a frozen object containing ONLY `keys`, preserving object identity across unrelated
 * store writes whenever every subscribed key's value is unchanged (`Object.is`).
 */
function readFrozenSlice<K extends readonly AppStoreKey[]>(
  cacheRef: { current: CachedSlice | null },
  state: AppState,
  keys: readonly AppStoreKey[]
): SubscribedSlice<K> {
  if (keys.length === 0) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `K` is empty so `SubscribedSlice<K>` is an empty readonly object.
    return EMPTY_SLICE as SubscribedSlice<K>
  }
  const prev = cacheRef.current
  if (prev && sameKeyList(prev.keys, keys)) {
    let unchanged = true
    for (let i = 0; i < keys.length; i += 1) {
      if (!Object.is(prev.values[i], state[keys[i]])) {
        unchanged = false
        break
      }
    }
    if (unchanged) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `prev.slice` was built from the exact same `keys` and values.
      return prev.slice as SubscribedSlice<K>
    }
  }
  const values: unknown[] = []
  const picked: Record<string, unknown> = {}
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    const value = state[key]
    values.push(value)
    picked[key] = value
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `picked` populates every key in `keys` from `state` and is frozen against mutation.
  const slice = Object.freeze(picked) as Readonly<Partial<AppState>>
  cacheRef.current = { keys, values, slice }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every key in `K[number]` is populated on `slice`.
  return slice as SubscribedSlice<K>
}

/**
 * Subscribes to a single top-level AppState key via `useAppStore.subscribeKeys`,
 * waking only when that key changes instead of on every unrelated store write.
 */
export function useAppStoreKey<K extends AppStoreKey>(key: K): AppState[K]
export function useAppStoreKey<K extends AppStoreKey, R>(
  key: K,
  selector: (value: AppState[K]) => R
): R
export function useAppStoreKey<K extends AppStoreKey, R>(
  key: K,
  selector?: (value: AppState[K]) => R
): AppState[K] | R {
  const subscribe = useCallback(
    (listener: () => void) => subscribeAppStoreKeys(getSingleKeyTuple(key), listener),
    [key]
  )
  const getSnapshot = useCallback((): AppState[K] | R => {
    const value = getAppStoreState()[key]
    return selector ? selector(value) : value
  }, [key, selector])
  const getServerSnapshot = useCallback((): AppState[K] | R => {
    const value = getInitialAppStoreState()[key]
    return selector ? selector(value) : value
  }, [key, selector])
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

/**
 * Conditionally subscribes to a single top-level AppState key.
 * When `enabled` is false, registers zero store listeners and returns `fallback`.
 */
export function useAppStoreKeyWhen<K extends AppStoreKey, R, F = R>(
  enabled: boolean,
  key: K,
  selector: (value: AppState[K]) => R,
  fallback: F
): R | F {
  const subscribeEnabled = useCallback(
    (listener: () => void) => subscribeAppStoreKeys(getSingleKeyTuple(key), listener),
    [key]
  )
  const getSnapshot = useCallback(
    (): R | F => (enabled ? selector(getAppStoreState()[key]) : fallback),
    [enabled, fallback, key, selector]
  )
  const getServerSnapshot = useCallback(
    (): R | F => (enabled ? selector(getInitialAppStoreState()[key]) : fallback),
    [enabled, fallback, key, selector]
  )
  return useSyncExternalStore(
    enabled ? subscribeEnabled : subscribeToNothing,
    getSnapshot,
    getServerSnapshot
  )
}

/**
 * Subscribes to a fixed tuple of top-level AppState keys via `useAppStore.subscribeKeys`.
 * TypeScript rejects dynamic/union key tuples and unsubscribed property reads, while runtime
 * slicing passes a frozen, identity-stable object containing only the subscribed keys.
 */
export function useAppStoreKeys<const K extends readonly AppStoreKey[], R>(
  keys: IsExactKeyTuple<K> extends true ? K : never,
  selector: (slice: SubscribedSlice<K>) => R
): R {
  const stableKeys = canonicalizeKeyList(keys)
  const clientSliceRef = useRef<CachedSlice | null>(null)
  const serverSliceRef = useRef<CachedSlice | null>(null)
  const subscribe = useCallback(
    (listener: () => void) => subscribeAppStoreKeys(stableKeys, listener),
    [stableKeys]
  )
  const getSnapshot = useCallback(
    (): R => selector(readFrozenSlice<K>(clientSliceRef, getAppStoreState(), stableKeys)),
    [selector, stableKeys]
  )
  const getServerSnapshot = useCallback(
    (): R => selector(readFrozenSlice<K>(serverSliceRef, getInitialAppStoreState(), stableKeys)),
    [selector, stableKeys]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

/**
 * Conditionally subscribes to a fixed tuple of top-level AppState keys.
 * When `enabled` is false, registers zero store listeners and returns `fallback`.
 */
export function useAppStoreKeysWhen<const K extends readonly AppStoreKey[], R, F = R>(
  enabled: boolean,
  keys: IsExactKeyTuple<K> extends true ? K : never,
  selector: (slice: SubscribedSlice<K>) => R,
  fallback: F
): R | F {
  const stableKeys = canonicalizeKeyList(keys)
  const clientSliceRef = useRef<CachedSlice | null>(null)
  const serverSliceRef = useRef<CachedSlice | null>(null)
  const subscribeEnabled = useCallback(
    (listener: () => void) => subscribeAppStoreKeys(stableKeys, listener),
    [stableKeys]
  )
  const getSnapshot = useCallback(
    (): R | F =>
      enabled
        ? selector(readFrozenSlice<K>(clientSliceRef, getAppStoreState(), stableKeys))
        : fallback,
    [enabled, fallback, selector, stableKeys]
  )
  const getServerSnapshot = useCallback(
    (): R | F =>
      enabled
        ? selector(readFrozenSlice<K>(serverSliceRef, getInitialAppStoreState(), stableKeys))
        : fallback,
    [enabled, fallback, selector, stableKeys]
  )
  return useSyncExternalStore(
    enabled ? subscribeEnabled : subscribeToNothing,
    getSnapshot,
    getServerSnapshot
  )
}
