import { useStore, type StateCreator, type StoreApi, type UseBoundStore } from 'zustand'
import {
  ChunkedSnapshotTable,
  materializeOwnEnumerable,
  type SnapshotKey
} from './chunked-snapshot'

type StoreListener<T> = (state: T, previousState: T) => void
type KeySubscription<T> = { active: boolean; readonly fn: StoreListener<T> }

export const CHUNKED_FORCE_PUBLISH = Symbol('chunked-force-publish')

export type ChunkedStoreApi<T> = StoreApi<T> & {
  /** Explicit, sound key-scoped subscription: wakes only when at least one listed top-level key changes (or on non-object replace). */
  subscribeKeys: (
    keys: readonly (keyof T & SnapshotKey)[],
    listener: StoreListener<T>,
    phase?: 'beforeObservers'
  ) => () => void
  [CHUNKED_FORCE_PUBLISH]?: (extraKeys: readonly SnapshotKey[], fn: () => void) => void
}

function createChunkedStoreImpl<T extends object>(
  createState: StateCreator<T, [], []>
): UseBoundStore<ChunkedStoreApi<T>> {
  let table: ChunkedSnapshotTable<T> | null = null
  let state!: T
  let initialState!: T
  let forcedExtraKeys: readonly SnapshotKey[] | null = null

  const listeners = new Set<StoreListener<T>>()
  const listenersByKey = new Map<SnapshotKey, Set<KeySubscription<T>>>()

  const beforeObservers = new Map<SnapshotKey, Set<KeySubscription<T>>>()
  const notifyKeyListeners = (
    buckets: typeof listenersByKey,
    previous: T,
    changedKeys: readonly SnapshotKey[] | null
  ): void => {
    if (buckets.size === 0) {
      return
    }
    if (changedKeys === null) {
      const unique = new Set<KeySubscription<T>>()
      buckets.forEach((bucket) => bucket.forEach((sub) => unique.add(sub)))
      unique.forEach((sub) => {
        if (sub.active) {
          sub.fn(state, previous)
        }
      })
      return
    }
    if (changedKeys.length === 0) {
      return
    }
    if (changedKeys.length === 1) {
      const bucket = buckets.get(changedKeys[0])
      if (bucket && bucket.size > 0) {
        for (const sub of Array.from(bucket)) {
          if (sub.active) {
            sub.fn(state, previous)
          }
        }
      }
      return
    }
    let unique: Set<KeySubscription<T>> | null = null
    for (let i = 0; i < changedKeys.length; i += 1) {
      const bucket = buckets.get(changedKeys[i])
      if (bucket && bucket.size > 0) {
        unique ??= new Set()
        bucket.forEach((sub) => unique!.add(sub))
      }
    }
    unique?.forEach((sub) => {
      if (sub.active) {
        sub.fn(state, previous)
      }
    })
  }

  const commitTransition = (next: T, changedKeys: readonly SnapshotKey[] | null): void => {
    const extra = forcedExtraKeys
    forcedExtraKeys = null
    const mergedKeys =
      changedKeys !== null && extra !== null && extra.length > 0
        ? [...changedKeys, ...extra]
        : changedKeys
    const previous = state
    state = next
    notifyKeyListeners(beforeObservers, previous, mergedKeys)
    // Read live `state` per iteration so re-entrant writes never hand older snapshots to later subscribers.
    for (const listener of listeners) {
      listener(state, previous)
    }
    notifyKeyListeners(listenersByKey, previous, mergedKeys)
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
    if (Object.is(nextState, state) && forcedExtraKeys === null) {
      return
    }
    const shouldReplace = replace ?? (typeof nextState !== 'object' || nextState === null)
    if (shouldReplace) {
      if (nextState === null || typeof nextState !== 'object') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mirrors Zustand replace semantics for non-object values.
        commitTransition(nextState as T, null)
        return
      }
      if (table.isOwnSnapshot(nextState)) {
        if (state === null || typeof state !== 'object') {
          commitTransition(nextState, null)
          return
        }
        const transition = table.replaceWithOwnSnapshot(state, nextState)
        const target =
          Object.is(transition.snapshot, state) && forcedExtraKeys !== null
            ? table.cloneIdentity(state)
            : transition.snapshot
        commitTransition(target, transition.changedKeys)
        return
      }
      // Materialize user-supplied replacement getters BEFORE capturing live `state` so re-entrant writes settle first.
      const materialized = materializeOwnEnumerable(nextState)
      if (state === null || typeof state !== 'object') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace=true provides a complete T record.
        const created = ChunkedSnapshotTable.create(materialized as T)
        table = created.table
        commitTransition(created.initial, null)
        return
      }
      const transition = table.replaceWithMaterialized(state, materialized)
      commitTransition(transition.snapshot, transition.changedKeys)
      return
    }
    if (nextState === null || typeof nextState !== 'object') {
      if (forcedExtraKeys !== null && state !== null && typeof state === 'object') {
        commitTransition(table.cloneIdentity(state), [])
      }
      return
    }
    // Materialize partial getters BEFORE capturing live `state` so re-entrant writes settle first.
    const materialized = materializeOwnEnumerable(nextState)
    if (state === null || typeof state !== 'object') {
      return
    }
    const transition = table.applyMaterializedPartial(state, materialized)
    if (transition) {
      commitTransition(transition.snapshot, transition.changedKeys)
    } else if (forcedExtraKeys !== null) {
      commitTransition(table.cloneIdentity(state), [])
    }
  }

  const getState: StoreApi<T>['getState'] = () => state
  const getInitialState: StoreApi<T>['getInitialState'] = () => initialState
  const subscribe: StoreApi<T>['subscribe'] = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const subscribeKeys: ChunkedStoreApi<T>['subscribeKeys'] = (keys, listener, phase) => {
    const buckets = phase === 'beforeObservers' ? beforeObservers : listenersByKey
    const sub: KeySubscription<T> = { active: true, fn: listener }
    const uniqueKeys = Array.from(new Set<SnapshotKey>(keys))
    for (const key of uniqueKeys) {
      let bucket = buckets.get(key)
      if (!bucket) {
        buckets.set(key, (bucket = new Set()))
      }
      bucket.add(sub)
    }
    return () => {
      sub.active = false
      for (const key of uniqueKeys) {
        const bucket = buckets.get(key)
        if (bucket && (bucket.delete(sub), bucket.size === 0)) {
          buckets.delete(key)
        }
      }
    }
  }

  const api: ChunkedStoreApi<T> = {
    setState,
    getState,
    getInitialState,
    subscribe,
    subscribeKeys,
    [CHUNKED_FORCE_PUBLISH]: (extraKeys, fn) => {
      const previous = forcedExtraKeys
      forcedExtraKeys = extraKeys
      try {
        fn()
      } finally {
        forcedExtraKeys = previous
      }
    }
  }

  const rawInitial = createState(setState, getState, api)
  const created = ChunkedSnapshotTable.create(rawInitial)
  table = created.table
  initialState = created.initial
  state = initialState

  // Stock Zustand useStore(api, selector) preserves 100% React 19, React Compiler, and retained-view hook parity.
  const useBoundStore = <U = T>(selector?: (snapshot: T) => U): U =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches Zustand create() bound hook signature.
    useStore(api, selector as (snapshot: T) => U)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Object.assign attaches complete ChunkedStoreApi<T>.
  return Object.assign(useBoundStore, api) as UseBoundStore<ChunkedStoreApi<T>>
}

/** Curried Zustand store factory backed by 32-slot copy-on-write chunks instead of O(N) Object.assign clones. */
export function createChunkedStore<T extends object>(): (
  createState: StateCreator<T, [], []>
) => UseBoundStore<ChunkedStoreApi<T>> {
  return createChunkedStoreImpl
}
