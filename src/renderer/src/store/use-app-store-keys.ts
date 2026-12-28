import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { AppStoreActions } from './actions'
import { useAppStore } from './index'
import { subscribeRecordEntry } from './keyed-subscriptions/record-entry-subscriptions'
import { useAppStateView, type AppStateView } from './retained-views/app-state-view'
import type { AppState } from './types'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export type AppStoreKey = Exclude<keyof AppState, keyof AppStoreActions>
type FieldList = readonly [AppStoreKey, ...AppStoreKey[]]
type IsUnion<T, All = T> = T extends unknown ? ([All] extends [T] ? false : true) : never
// A union in even one slot would expose fields that might not be subscribed.
type FixedFields<K extends FieldList> = number extends K['length']
  ? never
  : true extends IsUnion<K>
    ? never
    : { [I in keyof K]: true extends IsUnion<K[I]> ? never : K[I] }
type Fields<K extends FieldList> = Readonly<Pick<AppState, K[number]>>
type RecordField = {
  [K in AppStoreKey]: ExecutionHostId extends keyof AppState[K]
    ? AppState[K] extends Readonly<Record<string, unknown>>
      ? K
      : never
    : never
}[AppStoreKey]

const noopUnsubscribe = (): void => {}
const initialState = (view: AppStateView): AppState =>
  typeof view.getInitialState === 'function' ? view.getInitialState() : view.getState()
const isLive = (view: AppStateView): boolean => view === useAppStore

export const subscribeAppStoreKeys = (
  keys: readonly AppStoreKey[],
  listener: () => void
): (() => void) =>
  typeof useAppStore.subscribeKeys === 'function'
    ? useAppStore.subscribeKeys(keys, listener)
    : useAppStore.subscribe(listener)

export function useAppStoreKey<K extends AppStoreKey>(key: K): AppState[K]
export function useAppStoreKey<K extends AppStoreKey, R>(
  key: K,
  selector: (value: AppState[K]) => R
): R
export function useAppStoreKey<K extends AppStoreKey, R>(
  key: K,
  selector?: (value: AppState[K]) => R
): AppState[K] | R {
  return useKey<K, R | AppState[K]>(key, selector ?? identity)
}

function identity<T>(value: T): T {
  return value
}

export function useAppStoreKeyWhen<K extends AppStoreKey, R, F = R>(
  enabled: boolean,
  key: K,
  selector: (value: AppState[K]) => R,
  fallback: F
): R | F {
  const paused = useCallback(() => fallback, [fallback])
  return useKey<K, R | F>(key, selector, enabled ? undefined : paused)
}

// React retries a fresh selector result forever. Cache by snapshot without pinning old roots.
const snapshotTokens = new WeakMap<AppState, object>()

function snapshotReader<R>(getState: () => AppState, select: (state: AppState) => R): () => R {
  let lastToken: object | undefined
  let result: R
  return () => {
    const state = getState()
    let token = snapshotTokens.get(state)
    if (!token) {
      token = {}
      snapshotTokens.set(state, token)
    }
    if (token !== lastToken) {
      result = select(state)
      lastToken = token
    }
    return result
  }
}

function useKey<K extends AppStoreKey, R>(
  key: K,
  selector: (value: AppState[K]) => R,
  paused?: () => R
): R {
  const view = useAppStateView()
  const subscribe = useCallback(
    (listener: () => void) => subscribeAppStoreKeys([key], listener),
    [key]
  )
  const read = useMemo(
    () => snapshotReader(view.getState, (state) => selector(state[key])),
    [view, key, selector]
  )
  const initial = useCallback(() => selector(initialState(view)[key]), [view, key, selector])
  return useSyncExternalStore(
    !paused && isLive(view) ? subscribe : subscribeToNothing,
    paused ?? read,
    paused ?? initial
  )
}

// Keep the selected record stable without retaining a historical root or skipping forced updates.
function createPicker<K extends AppStoreKey>(keys: readonly K[]) {
  let picked: Pick<AppState, K> | undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: all listed fields are assigned before publishing.
  const empty = (): Pick<AppState, K> => ({}) as Pick<AppState, K>
  const pick = (state: AppState): Pick<AppState, K> => {
    const current = picked
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!
      const value = state[key]
      if (current && Object.is(current[key], value)) {
        continue
      }
      // The prefix already matched. Avoid reading those fields through the store proxy again.
      const next = empty()
      if (current) {
        for (let j = 0; j < i; j++) {
          const earlier = keys[j]!
          next[earlier] = current[earlier]
        }
      }
      next[key] = value
      for (let j = i + 1; j < keys.length; j++) {
        const later = keys[j]!
        next[later] = state[later]
      }
      picked = next
      return next
    }
    picked ??= empty()
    return picked
  }
  const release = (): void => {
    picked = undefined
  }
  const subscribe = (listener: () => void): (() => void) => subscribeAppStoreKeys(keys, listener)
  return { pick, subscribe, release }
}

function useFieldPicker<K extends AppStoreKey>(fields: readonly K[] | null) {
  const signature = fields?.join('\0')
  return useMemo(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: store field names cannot contain NUL.
    () => createPicker((signature?.split('\0') ?? []) as K[]),
    [signature]
  )
}

export function useAppStoreFields<const K extends FieldList, R>(
  keys: K & FixedFields<K>,
  selector: (state: Fields<NoInfer<K>>) => R
): R {
  return useFields<K[number], R>(useFieldPicker<K[number]>(keys), selector)
}

export function useAppStoreFieldsWhen<const K extends FieldList, R, F>(
  enabled: boolean,
  keys: K & FixedFields<K>,
  selector: (state: Fields<NoInfer<K>>) => R,
  fallback: F
): R | F {
  // Release the previous cache only after React commits a pause or a new field list.
  const picker = useFieldPicker<K[number]>(enabled ? keys : null)
  const committed = useRef(picker)
  useEffect(() => {
    if (committed.current !== picker) {
      committed.current.release()
      committed.current = picker
    }
  }, [picker])
  const paused = useCallback(() => fallback, [fallback])
  return useFields<K[number], R | F>(picker, selector, enabled ? undefined : paused)
}

function useFields<K extends AppStoreKey, R>(
  { pick, subscribe }: ReturnType<typeof createPicker<K>>,
  selector: (state: Pick<AppState, K>) => R,
  paused?: () => R
): R {
  const view = useAppStateView()
  const read = useMemo(
    () => snapshotReader(view.getState, (state) => selector(pick(state))),
    [view, pick, selector]
  )
  const initial = useCallback(() => selector(pick(initialState(view))), [view, pick, selector])
  return useSyncExternalStore(
    !paused && isLive(view) ? subscribe : subscribeToNothing,
    paused ?? read,
    paused ?? initial
  )
}

type EntryId<K extends RecordField> = keyof AppState[K] & string
type Entry<K extends RecordField> = AppState[K][EntryId<K>] | undefined

function readEntry<K extends RecordField>(
  state: AppState,
  field: K,
  id: EntryId<K> | null
): Entry<K> {
  const record = state[field]
  return record && id !== null && Object.hasOwn(record, id) ? record[id] : undefined
}

export const subscribeAppStoreEntry = <K extends RecordField>(
  field: K,
  id: EntryId<K>,
  listener: () => void
): (() => void) =>
  typeof useAppStore.subscribeKeys === 'function'
    ? subscribeRecordEntry(useAppStore, field, id, listener)
    : useAppStore.subscribe(listener)

/** A null id pauses the subscription. Missing entries, including deletions, read as undefined. */
export function useAppStoreEntry<K extends RecordField>(field: K, id: EntryId<K> | null): Entry<K>
export function useAppStoreEntry<K extends RecordField, R>(
  field: K,
  id: EntryId<K> | null,
  selector: (value: Entry<K>) => R
): R
export function useAppStoreEntry<K extends RecordField, R>(
  field: K,
  id: EntryId<K> | null,
  selector?: (value: Entry<K>) => R
): Entry<K> | R {
  const view = useAppStateView()
  const subscribe = useCallback(
    (listener: () => void) =>
      id === null ? noopUnsubscribe : subscribeAppStoreEntry(field, id, listener),
    [field, id]
  )
  const select = selector ?? identity
  const read = useMemo(
    () => snapshotReader(view.getState, (state) => select(readEntry(state, field, id))),
    [view, field, id, select]
  )
  const initial = useCallback(
    () => select(readEntry(initialState(view), field, id)),
    [view, field, id, select]
  )
  return useSyncExternalStore(
    isLive(view) && id !== null ? subscribe : subscribeToNothing,
    read,
    initial
  )
}
