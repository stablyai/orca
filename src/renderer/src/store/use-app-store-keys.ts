import { useCallback, useSyncExternalStore } from 'react'
import { useAppStore } from './index'
import type { AppState } from './types'

export type AppStoreKey = keyof AppState

declare const UNSUBSCRIBED_APP_STORE_KEY: unique symbol

type SingleLiteral<T> = [T] extends [never]
  ? never
  : (T extends unknown ? (k: T) => void : never) extends (k: infer U) => void
    ? [T] extends [U]
      ? T
      : never
    : never

type GuaranteedTupleKeys<K extends readonly AppStoreKey[]> = K extends readonly []
  ? never
  : K extends readonly [
        infer Head extends AppStoreKey,
        ...infer Tail extends readonly AppStoreKey[]
      ]
    ? SingleLiteral<Head> | GuaranteedTupleKeys<Tail>
    : never

/** Keys guaranteed to be subscribed across every union branch and fixed tuple element of `K`. */
type GuaranteedKeys<K extends readonly AppStoreKey[]> = (
  K extends readonly AppStoreKey[] ? (k: GuaranteedTupleKeys<K>) => void : never
) extends (k: infer U extends AppStoreKey) => void
  ? U
  : never

/**
 * Compile-time slice passed to multi-key selectors: exposes only `GuaranteedKeys<K>` and marks
 * unsubscribed keys with a private brand so `Partial<...>` selectors fail at compile time when a
 * key they read is omitted from `keys`.
 */
type SubscribedSlice<K extends readonly AppStoreKey[]> = Pick<AppState, GuaranteedKeys<K>> &
  Readonly<
    Partial<Record<Exclude<AppStoreKey, GuaranteedKeys<K>>, typeof UNSUBSCRIBED_APP_STORE_KEY>>
  >

const EMPTY_KEYS: readonly AppStoreKey[] = []
const MAX_KEY_TUPLE_CACHE_ENTRIES = 512
const singleKeyTupleCache = new Map<AppStoreKey, readonly [AppStoreKey]>()
const multiKeyTupleCache = new Map<string, readonly AppStoreKey[]>()
const sliceCacheByState = new WeakMap<AppState, Map<readonly AppStoreKey[], Partial<AppState>>>()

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

/** Shared per-(state, keys) object containing ONLY the subscribed keys so unsubscribed state cannot leak at runtime. */
function pickSubscribedSlice<K extends readonly AppStoreKey[]>(
  state: AppState,
  keys: readonly AppStoreKey[]
): SubscribedSlice<K> {
  let byKeys = sliceCacheByState.get(state)
  if (!byKeys) {
    byKeys = new Map()
    sliceCacheByState.set(state, byKeys)
  }
  let slice = byKeys.get(keys)
  if (!slice) {
    const picked: Record<string, unknown> = {}
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]
      picked[key] = state[key]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `picked` populates every key in `keys` from `state` and omits unsubscribed keys.
    slice = picked as Partial<AppState>
    if (byKeys.size < MAX_KEY_TUPLE_CACHE_ENTRIES) {
      byKeys.set(keys, slice)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every key in `GuaranteedKeys<K>` is present in `keys` and populated on `slice`.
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
 * Subscribes to an explicit set of top-level AppState keys via `useAppStore.subscribeKeys`.
 * TypeScript and runtime slicing enforce that `selector` only reads keys guaranteed to be in `keys`.
 */
export function useAppStoreKeys<const K extends readonly AppStoreKey[], R>(
  keys: K,
  selector: (slice: SubscribedSlice<K>) => R
): R {
  const stableKeys = canonicalizeKeyList(keys)
  const subscribe = useCallback(
    (listener: () => void) => subscribeAppStoreKeys(stableKeys, listener),
    [stableKeys]
  )
  const getSnapshot = useCallback(
    (): R => selector(pickSubscribedSlice<K>(getAppStoreState(), stableKeys)),
    [selector, stableKeys]
  )
  const getServerSnapshot = useCallback(
    (): R => selector(pickSubscribedSlice<K>(getInitialAppStoreState(), stableKeys)),
    [selector, stableKeys]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

/**
 * Conditionally subscribes to an explicit set of top-level AppState keys.
 * When `enabled` is false, registers zero store listeners and returns `fallback`.
 */
export function useAppStoreKeysWhen<const K extends readonly AppStoreKey[], R, F = R>(
  enabled: boolean,
  keys: K,
  selector: (slice: SubscribedSlice<K>) => R,
  fallback: F
): R | F {
  const stableKeys = canonicalizeKeyList(keys)
  const subscribeEnabled = useCallback(
    (listener: () => void) => subscribeAppStoreKeys(stableKeys, listener),
    [stableKeys]
  )
  const getSnapshot = useCallback(
    (): R | F =>
      enabled ? selector(pickSubscribedSlice<K>(getAppStoreState(), stableKeys)) : fallback,
    [enabled, fallback, selector, stableKeys]
  )
  const getServerSnapshot = useCallback(
    (): R | F =>
      enabled ? selector(pickSubscribedSlice<K>(getInitialAppStoreState(), stableKeys)) : fallback,
    [enabled, fallback, selector, stableKeys]
  )
  return useSyncExternalStore(
    enabled ? subscribeEnabled : subscribeToNothing,
    getSnapshot,
    getServerSnapshot
  )
}
