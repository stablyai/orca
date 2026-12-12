import { useCallback, useSyncExternalStore } from 'react'
import { useAppStore } from './index'
import type { AppState } from './types'

export type AppStoreKey = keyof AppState

/** Keys guaranteed to be subscribed in every branch of `K`; rejects dynamic union tuples and wide `AppStoreKey[]`. */
type GuaranteedKeys<K extends readonly AppStoreKey[]> = (
  K extends readonly AppStoreKey[]
    ? (k: number extends K['length'] ? never : K[number]) => void
    : never
) extends (k: infer U extends AppStoreKey) => void
  ? U
  : never

const EMPTY_KEYS: readonly AppStoreKey[] = []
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
 * TypeScript enforces that `selector` only reads keys guaranteed to be listed in `keys`.
 */
export function useAppStoreKeys<const K extends readonly AppStoreKey[], R>(
  keys: K,
  selector: (slice: Pick<AppState, GuaranteedKeys<K>>) => R
): R {
  const stableKeys = canonicalizeKeyList(keys)
  const subscribe = useCallback(
    (listener: () => void) => subscribeAppStoreKeys(stableKeys, listener),
    [stableKeys]
  )
  const getSnapshot = useCallback((): R => selector(getAppStoreState()), [selector])
  const getServerSnapshot = useCallback((): R => selector(getInitialAppStoreState()), [selector])
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

/**
 * Conditionally subscribes to an explicit set of top-level AppState keys.
 * When `enabled` is false, registers zero store listeners and returns `fallback`.
 */
export function useAppStoreKeysWhen<const K extends readonly AppStoreKey[], R, F = R>(
  enabled: boolean,
  keys: K,
  selector: (slice: Pick<AppState, GuaranteedKeys<K>>) => R,
  fallback: F
): R | F {
  const stableKeys = canonicalizeKeyList(keys)
  const subscribeEnabled = useCallback(
    (listener: () => void) => subscribeAppStoreKeys(stableKeys, listener),
    [stableKeys]
  )
  const getSnapshot = useCallback(
    (): R | F => (enabled ? selector(getAppStoreState()) : fallback),
    [enabled, fallback, selector]
  )
  const getServerSnapshot = useCallback(
    (): R | F => (enabled ? selector(getInitialAppStoreState()) : fallback),
    [enabled, fallback, selector]
  )
  return useSyncExternalStore(
    enabled ? subscribeEnabled : subscribeToNothing,
    getSnapshot,
    getServerSnapshot
  )
}
