import type { StateCreator, StoreApi, UseBoundStore } from 'zustand'
import { ChunkedSnapshotTable } from './chunked-snapshot'
import { FIELD_STORE_HANDLE, type FieldBinding, useFieldKeyedStoreValue } from './field-keyed-hook'
import { exposesSnapshot, invokeListenerSet, type SnapshotKey } from './snapshot-properties'

export { useFieldKeyedStoreValue }

type StoreListener<T> = (state: T, previousState: T) => void
type HookListener = () => void
type ListenerCensusHook = (delta: 1 | -1) => void
type ExtraChangedKeysRunner = (keys: readonly SnapshotKey[], fn: () => void) => void

export const FIELD_KEYED_LISTENER_CENSUS_HOOK = Symbol('field-keyed-listener-census-hook')
export const FIELD_KEYED_WITH_EXTRA_CHANGED_KEYS = Symbol('field-keyed-with-extra-changed-keys')

export type FieldKeyedStoreApi<T> = StoreApi<T> & {
  [FIELD_KEYED_LISTENER_CENSUS_HOOK]?: (hook: ListenerCensusHook) => void
  [FIELD_KEYED_WITH_EXTRA_CHANGED_KEYS]?: ExtraChangedKeysRunner
}

function identitySelector<T>(state: T): T {
  return state
}

function createFieldKeyedStoreImpl<T extends object>(
  createState: StateCreator<T, [], []>
): UseBoundStore<StoreApi<T>> {
  let table: ChunkedSnapshotTable<T> | null = null
  let state!: T
  let initialState!: T
  let censusHook: ListenerCensusHook | null = null
  let pendingExtraChangedKeys: readonly SnapshotKey[] | null = null

  const wildcardListeners = new Set<StoreListener<T>>()
  const wildcardHookListeners = new Set<HookListener>()
  const listenersByKey = new Map<SnapshotKey, Set<HookListener>>()
  const bindingByToken = new WeakMap<() => void, FieldBinding<T>>()

  const addKeyListener = (key: SnapshotKey, listener: HookListener): void => {
    let bucket = listenersByKey.get(key)
    if (!bucket) {
      listenersByKey.set(key, (bucket = new Set()))
    }
    bucket.add(listener)
  }

  const removeKeyListener = (key: SnapshotKey, listener: HookListener): void => {
    const bucket = listenersByKey.get(key)
    if (bucket && (bucket.delete(listener), bucket.size === 0)) {
      listenersByKey.delete(key)
    }
  }

  const notifyHookListeners = (changedKeys: readonly SnapshotKey[] | null): void => {
    invokeListenerSet(wildcardHookListeners)
    if (changedKeys === null) {
      const unique = new Set<HookListener>()
      listenersByKey.forEach((bucket) => bucket.forEach((fn) => unique.add(fn)))
      unique.forEach((fn) => fn())
    } else if (changedKeys.length === 1) {
      const bucket = listenersByKey.get(changedKeys[0])
      if (bucket) {
        invokeListenerSet(bucket)
      }
    } else if (changedKeys.length > 1) {
      let unique: Set<HookListener> | null = null
      for (let i = 0; i < changedKeys.length; i += 1) {
        const bucket = listenersByKey.get(changedKeys[i])
        if (bucket && bucket.size > 0) {
          unique ??= new Set()
          bucket.forEach((fn) => unique!.add(fn))
        }
      }
      unique?.forEach((fn) => fn())
    }
  }

  const commitTransition = (next: T, changedKeys: readonly SnapshotKey[] | null): void => {
    const extra = pendingExtraChangedKeys
    pendingExtraChangedKeys = null
    const mergedKeys =
      changedKeys !== null && extra !== null && extra.length > 0
        ? [...changedKeys, ...extra]
        : changedKeys
    const previous = state
    state = next
    // Read live `state` per iteration so re-entrant writes never hand older snapshots to later subscribers.
    for (const listener of wildcardListeners) {
      listener(state, previous)
    }
    notifyHookListeners(mergedKeys)
  }

  const setState: StoreApi<T>['setState'] = (partial, replace) => {
    if (!table) {
      return
    }
    const nextState =
      typeof partial === 'function'
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches Zustand StoreApi functional updater signature.
          (partial as (state: T) => T | Partial<T>)(state)
        : partial
    if (Object.is(nextState, state)) {
      return
    }
    const shouldReplace = replace ?? (typeof nextState !== 'object' || nextState === null)
    if (shouldReplace) {
      if (nextState === null || typeof nextState !== 'object') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mirrors Zustand replace semantics for non-object values.
        commitTransition(nextState as T, null)
        return
      }
      if (state === null || typeof state !== 'object') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace=true provides a complete T snapshot.
        const created = ChunkedSnapshotTable.create(nextState as T)
        table = created.table
        commitTransition(created.initial, null)
        return
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace=true provides a complete T snapshot.
      const transition = table.replaceWith(state, nextState as T)
      if (transition) {
        commitTransition(transition.snapshot, transition.changedKeys)
      }
      return
    }
    if (
      nextState === null ||
      typeof nextState !== 'object' ||
      state === null ||
      typeof state !== 'object'
    ) {
      return
    }
    const transition = table.applyPartial(state, nextState)
    if (transition) {
      commitTransition(transition.snapshot, transition.changedKeys)
    }
  }

  const getState: StoreApi<T>['getState'] = () => state
  const getInitialState: StoreApi<T>['getInitialState'] = () => initialState
  const subscribe: StoreApi<T>['subscribe'] = (listener) => {
    wildcardListeners.add(listener)
    return () => wildcardListeners.delete(listener)
  }

  const api: FieldKeyedStoreApi<T> = {
    setState,
    getState,
    getInitialState,
    subscribe,
    [FIELD_KEYED_LISTENER_CENSUS_HOOK]: (hook) => {
      censusHook = hook
    },
    [FIELD_KEYED_WITH_EXTRA_CHANGED_KEYS]: (keys, fn) => {
      const previous = pendingExtraChangedKeys
      pendingExtraChangedKeys = keys
      try {
        fn()
      } finally {
        pendingExtraChangedKeys = previous
      }
    }
  }

  const rawInitial = createState(setState, getState, api)
  const created = ChunkedSnapshotTable.create(rawInitial)
  table = created.table
  initialState = created.initial
  state = initialState

  const createBinding = (): FieldBinding<T> => {
    let onStoreChange: HookListener | null = null
    let active = false
    let inNotification = false
    const subscribedKeys = new Set<SnapshotKey>()
    let subscribedWildcard = false
    let pendingKeys = new Set<SnapshotKey>()
    let pendingWildcard = false

    const listener: HookListener = () => {
      if (!active || !onStoreChange) {
        return
      }
      const prevInNotification = inNotification
      inNotification = true
      try {
        onStoreChange()
      } finally {
        inNotification = prevInNotification
      }
    }

    const clearSubscribed = (): void => {
      if (subscribedWildcard) {
        wildcardHookListeners.delete(listener)
        subscribedWildcard = false
      }
      subscribedKeys.forEach((key) => removeKeyListener(key, listener))
      subscribedKeys.clear()
    }

    const syncSubscribed = (
      nextKeys: ReadonlySet<SnapshotKey>,
      nextWildcard: boolean,
      prune: boolean
    ): void => {
      if (nextWildcard && !subscribedWildcard) {
        clearSubscribed()
        wildcardHookListeners.add(listener)
        subscribedWildcard = true
        return
      }
      if (subscribedWildcard) {
        if (!prune || nextWildcard) {
          return
        }
        wildcardHookListeners.delete(listener)
        subscribedWildcard = false
      }
      nextKeys.forEach((key) => {
        if (!subscribedKeys.has(key)) {
          subscribedKeys.add(key)
          addKeyListener(key, listener)
        }
      })
      if (prune) {
        subscribedKeys.forEach((key) => {
          if (!nextKeys.has(key)) {
            subscribedKeys.delete(key)
            removeKeyListener(key, listener)
          }
        })
      }
    }

    const subscribeHook = (notify: HookListener): (() => void) => {
      onStoreChange = notify
      active = true
      syncSubscribed(pendingKeys, pendingWildcard, true)
      censusHook?.(1)
      let released = false
      return () => {
        if (!released) {
          released = true
          censusHook?.(-1)
        }
        pendingKeys = new Set(subscribedKeys)
        pendingWildcard = subscribedWildcard
        active = false
        onStoreChange = null
        clearSubscribed()
      }
    }

    const readSnapshot = <U>(selector: (snapshot: T) => U): U => {
      const currentState = api.getState()
      if (!table || currentState === null || typeof currentState !== 'object') {
        return selector(currentState)
      }
      const { result, deps, wildcard } = table.trackRead(currentState, selector)
      // Zero-read selectors (external generation counters, WeakMap memoized cache hits) and snapshot-exposing results fall back to wildcard.
      const isWildcard = wildcard || deps.size === 0 || exposesSnapshot(result, currentState)
      if (active) {
        syncSubscribed(deps, isWildcard, inNotification)
      } else {
        pendingKeys = deps
        pendingWildcard = isWildcard
      }
      return result
    }

    return { subscribe: subscribeHook, readSnapshot }
  }

  const boundApi = Object.assign(api, {
    [FIELD_STORE_HANDLE]: {
      api,
      getBinding: (token: () => void) => {
        let binding = bindingByToken.get(token)
        if (!binding) {
          bindingByToken.set(token, (binding = createBinding()))
        }
        return binding
      }
    }
  })

  function useBoundStore(): T
  function useBoundStore<U>(selector: (state: T) => U): U
  function useBoundStore<U = T>(selector?: (state: T) => U): U {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: overload ensures U = T when selector is omitted.
    return useFieldKeyedStoreValue(boundApi, (selector ?? identitySelector) as (state: T) => U)
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Object.assign attaches the complete StoreApi<T> onto useBoundStore.
  return Object.assign(useBoundStore, boundApi) as UseBoundStore<StoreApi<T>>
}

/** Curried Zustand-compatible store factory with chunked copy-on-write snapshots and field-keyed React selector dispatch. */
export function createFieldKeyedStore<T extends object>(): (
  createState: StateCreator<T, [], []>
) => UseBoundStore<StoreApi<T>> {
  return createFieldKeyedStoreImpl
}
