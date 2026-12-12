import { useDebugValue, useState, useSyncExternalStore } from 'react'
import type { StateCreator, StoreApi, UseBoundStore } from 'zustand'
import { ChunkedSnapshotTable, type SnapshotKey } from './chunked-snapshot'

type StoreListener<T> = (state: T, previousState: T) => void
type HookListener = () => void
type ListenerCensusHook = (delta: 1 | -1) => void

export const FIELD_KEYED_LISTENER_CENSUS_HOOK = Symbol('field-keyed-listener-census-hook')

export type FieldKeyedCensusAwareApi<T> = StoreApi<T> & {
  [FIELD_KEYED_LISTENER_CENSUS_HOOK]?: (hook: ListenerCensusHook) => void
}

type FieldBinding<T> = {
  readonly subscribe: (onStoreChange: HookListener) => () => void
  readonly readSnapshot: <U>(selector: (state: T) => U) => U
}

function identitySelector<T>(state: T): T {
  return state
}

function invokeSet(set: Set<HookListener>): void {
  if (set.size === 0) {
    return
  }
  if (set.size === 1) {
    set.values().next().value?.()
    return
  }
  for (const listener of Array.from(set)) {
    if (set.has(listener)) {
      listener()
    }
  }
}

function createFieldKeyedStoreImpl<T extends object>(
  createState: StateCreator<T, [], []>
): UseBoundStore<StoreApi<T>> {
  let table: ChunkedSnapshotTable<T> | null = null
  let state!: T
  let initialState!: T
  let censusHook: ListenerCensusHook | null = null

  const wildcardListeners = new Set<StoreListener<T>>()
  const wildcardHookListeners = new Set<HookListener>()
  const listenersByKey = new Map<SnapshotKey, Set<HookListener>>()

  const addKeyListener = (key: SnapshotKey, listener: HookListener): void => {
    let bucket = listenersByKey.get(key)
    if (!bucket) {
      bucket = new Set()
      listenersByKey.set(key, bucket)
    }
    bucket.add(listener)
  }

  const removeKeyListener = (key: SnapshotKey, listener: HookListener): void => {
    const bucket = listenersByKey.get(key)
    if (!bucket) {
      return
    }
    bucket.delete(listener)
    if (bucket.size === 0) {
      listenersByKey.delete(key)
    }
  }

  const notifyHookListeners = (changedKeys: readonly SnapshotKey[] | null): void => {
    invokeSet(wildcardHookListeners)
    if (changedKeys === null) {
      if (listenersByKey.size === 0) {
        return
      }
      const unique = new Set<HookListener>()
      for (const bucket of listenersByKey.values()) {
        for (const listener of bucket) {
          unique.add(listener)
        }
      }
      for (const listener of unique) {
        listener()
      }
      return
    }
    if (changedKeys.length === 1) {
      const bucket = listenersByKey.get(changedKeys[0])
      if (bucket) {
        invokeSet(bucket)
      }
      return
    }
    let unique: Set<HookListener> | null = null
    for (let i = 0; i < changedKeys.length; i += 1) {
      const bucket = listenersByKey.get(changedKeys[i])
      if (bucket && bucket.size > 0) {
        unique ??= new Set()
        for (const listener of bucket) {
          unique.add(listener)
        }
      }
    }
    unique?.forEach((listener) => listener())
  }

  const commitTransition = (next: T, changedKeys: readonly SnapshotKey[] | null): void => {
    const previous = state
    state = next
    for (const listener of wildcardListeners) {
      listener(next, previous)
    }
    notifyHookListeners(changedKeys)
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
        const record = nextState as T
        table = new ChunkedSnapshotTable(record)
        commitTransition(table.createInitial(record), null)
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
    return () => {
      wildcardListeners.delete(listener)
    }
  }

  const api: FieldKeyedCensusAwareApi<T> = {
    setState,
    getState,
    getInitialState,
    subscribe,
    [FIELD_KEYED_LISTENER_CENSUS_HOOK]: (hook) => {
      censusHook = hook
    }
  }

  const rawInitial = createState(setState, getState, api)
  table = new ChunkedSnapshotTable(rawInitial)
  initialState = table.createInitial(rawInitial)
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

    const syncSubscribed = (
      nextKeys: ReadonlySet<SnapshotKey>,
      nextWildcard: boolean,
      prune: boolean
    ): void => {
      if (nextWildcard && !subscribedWildcard) {
        for (const key of subscribedKeys) {
          removeKeyListener(key, listener)
        }
        subscribedKeys.clear()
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
      for (const key of nextKeys) {
        if (!subscribedKeys.has(key)) {
          subscribedKeys.add(key)
          addKeyListener(key, listener)
        }
      }
      if (prune) {
        for (const key of subscribedKeys) {
          if (!nextKeys.has(key)) {
            subscribedKeys.delete(key)
            removeKeyListener(key, listener)
          }
        }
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
        // Preserve committed subscriptions across StrictMode / React Activity remounts.
        pendingKeys = new Set(subscribedKeys)
        pendingWildcard = subscribedWildcard
        active = false
        onStoreChange = null
        if (subscribedWildcard) {
          wildcardHookListeners.delete(listener)
          subscribedWildcard = false
        }
        for (const key of subscribedKeys) {
          removeKeyListener(key, listener)
        }
        subscribedKeys.clear()
      }
    }

    const readSnapshot = <U>(selector: (snapshot: T) => U): U => {
      const currentState = api.getState()
      if (!table || currentState === null || typeof currentState !== 'object') {
        return selector(currentState)
      }
      const { result, deps, wildcard } = table.trackRead(currentState, selector)
      const isWildcard = wildcard || Object.is(result, currentState)
      if (active) {
        // Inside notification: committed selector -> exact reconcile. During render: union-add only for concurrent-render safety.
        syncSubscribed(deps, isWildcard, inNotification)
      } else {
        pendingKeys = deps
        pendingWildcard = isWildcard
      }
      return result
    }

    return { subscribe: subscribeHook, readSnapshot }
  }

  function useBoundStore(): T
  function useBoundStore<U>(selector: (state: T) => U): U
  function useBoundStore<U = T>(selector?: (state: T) => U): U {
    const [binding] = useState(createBinding)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: overload ensures U = T when selector is omitted.
    const select = (selector ?? identitySelector) as (state: T) => U
    const slice = useSyncExternalStore(
      binding.subscribe,
      () => binding.readSnapshot(select),
      () => select(api.getInitialState())
    )
    useDebugValue(slice)
    return slice
  }

  Object.assign(useBoundStore, api)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Object.assign attaches the complete StoreApi<T> onto useBoundStore.
  return useBoundStore as UseBoundStore<StoreApi<T>>
}

/** Curried Zustand-compatible store factory with chunked copy-on-write snapshots and field-keyed React selector dispatch. */
export function createFieldKeyedStore<T extends object>(): (
  createState: StateCreator<T, [], []>
) => UseBoundStore<StoreApi<T>> {
  return (createState) => createFieldKeyedStoreImpl(createState)
}
