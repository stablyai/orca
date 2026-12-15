import { useCallback, useRef, useSyncExternalStore } from 'react'
import { useAppStore } from './index'
import type { AppState } from './types'

export type AppStoreKey = keyof AppState

type EqualityFn<T> = (a: T, b: T) => boolean
type CachedResult<T> = { value: T }

const noopUnsubscribe = (): void => {}
const subscribeToNothing = (): (() => void) => noopUnsubscribe

// Non-hook helpers so React Compiler does not treat Zustand store methods as bare hook references.
const getAppStoreState = (): AppState => useAppStore.getState()
const getInitialAppStoreState = (): AppState =>
  typeof useAppStore.getInitialState === 'function'
    ? useAppStore.getInitialState()
    : useAppStore.getState()
export const subscribeAppStoreKeys = (
  keys: readonly AppStoreKey[],
  listener: () => void
): (() => void) =>
  typeof useAppStore.subscribeKeys === 'function'
    ? useAppStore.subscribeKeys(keys, listener)
    : useAppStore.subscribe(listener)

/** Use a stable key list for selectors that already take a subset of AppState. */
export function useAppStoreFields<K extends AppStoreKey, R>(
  keys: readonly K[],
  selector: (state: Pick<AppState, NoInfer<K>>) => R
): R {
  const subscribe = useCallback(
    (listener: () => void) => subscribeAppStoreKeys(keys, listener),
    [keys]
  )
  const getSnapshot = useCallback(() => selector(getAppStoreState()), [selector])
  const getServerSnapshot = useCallback(() => selector(getInitialAppStoreState()), [selector])
  return useSyncExternalStore(
    keys.length > 0 ? subscribe : subscribeToNothing,
    getSnapshot,
    getServerSnapshot
  )
}

function stabilizeResult<T>(
  cacheRef: { current: CachedResult<T> | null },
  next: T,
  equality: EqualityFn<T>
): T {
  if (equality === Object.is) {
    cacheRef.current = null
    return next
  }
  const cached = cacheRef.current
  if (cached && equality(cached.value, next)) {
    return cached.value
  }
  cacheRef.current = { value: next }
  return next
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
    (listener: () => void) => subscribeAppStoreKeys([key], listener),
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
    (listener: () => void) => subscribeAppStoreKeys([key], listener),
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
 * Subscribes to two top-level AppState keys via `useAppStore.subscribeKeys` and passes
 * only those two values positionally to `selector`, preventing any unsubscribed state read.
 */
export function useAppStoreKeys2<K1 extends AppStoreKey, K2 extends AppStoreKey, R>(
  key1: K1,
  key2: K2,
  selector: (value1: AppState[K1], value2: AppState[K2]) => R,
  equality: EqualityFn<R> = Object.is
): R {
  const clientRef = useRef<CachedResult<R> | null>(null)
  const serverRef = useRef<CachedResult<R> | null>(null)
  const subscribe = useCallback(
    (listener: () => void) => subscribeAppStoreKeys([key1, key2], listener),
    [key1, key2]
  )
  const getSnapshot = useCallback((): R => {
    const state = getAppStoreState()
    return stabilizeResult(clientRef, selector(state[key1], state[key2]), equality)
  }, [equality, key1, key2, selector])
  const getServerSnapshot = useCallback((): R => {
    const state = getInitialAppStoreState()
    return stabilizeResult(serverRef, selector(state[key1], state[key2]), equality)
  }, [equality, key1, key2, selector])
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

/**
 * Conditionally subscribes to two top-level AppState keys.
 * When `enabled` is false, registers zero store listeners and returns `fallback`.
 */
export function useAppStoreKeys2When<K1 extends AppStoreKey, K2 extends AppStoreKey, R, F = R>(
  enabled: boolean,
  key1: K1,
  key2: K2,
  selector: (value1: AppState[K1], value2: AppState[K2]) => R,
  fallback: F,
  equality: EqualityFn<R | F> = Object.is
): R | F {
  const clientRef = useRef<CachedResult<R | F> | null>(null)
  const serverRef = useRef<CachedResult<R | F> | null>(null)
  const subscribeEnabled = useCallback(
    (listener: () => void) => subscribeAppStoreKeys([key1, key2], listener),
    [key1, key2]
  )
  const getSnapshot = useCallback((): R | F => {
    const state = enabled ? getAppStoreState() : null
    const next = state ? selector(state[key1], state[key2]) : fallback
    return stabilizeResult(clientRef, next, equality)
  }, [enabled, equality, fallback, key1, key2, selector])
  const getServerSnapshot = useCallback((): R | F => {
    const state = enabled ? getInitialAppStoreState() : null
    const next = state ? selector(state[key1], state[key2]) : fallback
    return stabilizeResult(serverRef, next, equality)
  }, [enabled, equality, fallback, key1, key2, selector])
  return useSyncExternalStore(
    enabled ? subscribeEnabled : subscribeToNothing,
    getSnapshot,
    getServerSnapshot
  )
}

/**
 * Subscribes to three top-level AppState keys via `useAppStore.subscribeKeys` and passes
 * only those three values positionally to `selector`, preventing any unsubscribed state read.
 */
export function useAppStoreKeys3<
  K1 extends AppStoreKey,
  K2 extends AppStoreKey,
  K3 extends AppStoreKey,
  R
>(
  key1: K1,
  key2: K2,
  key3: K3,
  selector: (value1: AppState[K1], value2: AppState[K2], value3: AppState[K3]) => R,
  equality: EqualityFn<R> = Object.is
): R {
  const clientRef = useRef<CachedResult<R> | null>(null)
  const serverRef = useRef<CachedResult<R> | null>(null)
  const subscribe = useCallback(
    (listener: () => void) => subscribeAppStoreKeys([key1, key2, key3], listener),
    [key1, key2, key3]
  )
  const getSnapshot = useCallback((): R => {
    const state = getAppStoreState()
    return stabilizeResult(clientRef, selector(state[key1], state[key2], state[key3]), equality)
  }, [equality, key1, key2, key3, selector])
  const getServerSnapshot = useCallback((): R => {
    const state = getInitialAppStoreState()
    return stabilizeResult(serverRef, selector(state[key1], state[key2], state[key3]), equality)
  }, [equality, key1, key2, key3, selector])
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

/**
 * Conditionally subscribes to three top-level AppState keys.
 * When `enabled` is false, registers zero store listeners and returns `fallback`.
 */
export function useAppStoreKeys3When<
  K1 extends AppStoreKey,
  K2 extends AppStoreKey,
  K3 extends AppStoreKey,
  R,
  F = R
>(
  enabled: boolean,
  key1: K1,
  key2: K2,
  key3: K3,
  selector: (value1: AppState[K1], value2: AppState[K2], value3: AppState[K3]) => R,
  fallback: F,
  equality: EqualityFn<R | F> = Object.is
): R | F {
  const clientRef = useRef<CachedResult<R | F> | null>(null)
  const serverRef = useRef<CachedResult<R | F> | null>(null)
  const subscribeEnabled = useCallback(
    (listener: () => void) => subscribeAppStoreKeys([key1, key2, key3], listener),
    [key1, key2, key3]
  )
  const getSnapshot = useCallback((): R | F => {
    const state = enabled ? getAppStoreState() : null
    const next = state ? selector(state[key1], state[key2], state[key3]) : fallback
    return stabilizeResult(clientRef, next, equality)
  }, [enabled, equality, fallback, key1, key2, key3, selector])
  const getServerSnapshot = useCallback((): R | F => {
    const state = enabled ? getInitialAppStoreState() : null
    const next = state ? selector(state[key1], state[key2], state[key3]) : fallback
    return stabilizeResult(serverRef, next, equality)
  }, [enabled, equality, fallback, key1, key2, key3, selector])
  return useSyncExternalStore(
    enabled ? subscribeEnabled : subscribeToNothing,
    getSnapshot,
    getServerSnapshot
  )
}
