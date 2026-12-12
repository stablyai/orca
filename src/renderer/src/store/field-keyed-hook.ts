import { useCallback, useDebugValue, useSyncExternalStore } from 'react'
import type { StoreApi } from 'zustand'

export const FIELD_STORE_HANDLE = Symbol('field-store-handle')

export type FieldBinding<T> = {
  readonly subscribe: (onStoreChange: () => void) => () => void
  readonly readSnapshot: <U>(selector: (state: T) => U) => U
}

export type FieldStoreHandle<T> = {
  readonly api: StoreApi<T>
  readonly getBinding: (token: () => void) => FieldBinding<T>
}

const noopSubscribe = (): (() => void) => () => undefined

/** Uniform store-reading hook supporting field-keyed stores, plain Zustand stores, and selector-only test doubles without hook-order drift. */
export function useFieldKeyedStoreValue<T, U>(
  store: Pick<StoreApi<T>, 'getState' | 'getInitialState' | 'subscribe'>,
  selector: (state: T) => U
): U {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: optional internal symbol attached only to createFieldKeyedStore instances.
  const handle = (store as { [FIELD_STORE_HANDLE]?: FieldStoreHandle<T> })[FIELD_STORE_HANDLE]
  const readFallback = (): U => {
    if (typeof store.getState === 'function') {
      return selector(store.getState())
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selector-only test doubles invoke selector with their mock state.
    return (store as unknown as (sel: (state: T) => U) => U)(selector)
  }
  const token = useCallback(
    () => (handle ? handle.api.getInitialState : store.getState),
    [handle, store]
  )
  const binding = handle ? handle.getBinding(token) : null
  const subscribe = binding
    ? binding.subscribe
    : typeof store.subscribe === 'function'
      ? store.subscribe
      : noopSubscribe
  const slice = useSyncExternalStore(
    subscribe,
    () => (binding ? binding.readSnapshot(selector) : readFallback()),
    () =>
      typeof store.getInitialState === 'function'
        ? selector(store.getInitialState())
        : readFallback()
  )
  useDebugValue(slice)
  return slice
}
