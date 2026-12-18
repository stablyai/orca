import type { ChunkedStoreApi } from '../create-chunked-store'
import { readRecordChanges } from '../record-transitions/keyed-record-change-reads'
import type { KeyedSnapshot } from '../record-transitions/keyed-record-transitions'

type Store<T> = Pick<ChunkedStoreApi<T>, 'getState' | 'subscribeKeys'>
type Subscription = { value: unknown; listener: () => void }
type Field = { byId: Map<string, Set<Subscription>>; unsubscribe: () => void }

const fieldsByStore = new WeakMap<object, Map<string, Field>>()
const emptyRecord: KeyedSnapshot = {}

function entry(record: KeyedSnapshot, id: string): unknown {
  return Object.hasOwn(record, id) ? record[id] : undefined
}

function watchField<K extends string, T extends Record<K, KeyedSnapshot>>(
  store: Store<T>,
  field: K
): Field {
  const byId = new Map<string, Set<Subscription>>()
  const unsubscribe = store.subscribeKeys([field], (state, previous) => {
    const after = state[field] ?? emptyRecord
    const before = previous[field] ?? emptyRecord
    const changes = readRecordChanges(after, before)
    if (!changes) {
      return
    }
    for (const id of changes.kind === 'addressed' ? changes.keys : byId.keys()) {
      const bucket = byId.get(id)
      if (!bucket || Object.is(entry(before, id), entry(after, id))) {
        continue
      }
      for (const subscription of bucket) {
        // An earlier listener can publish a newer value to this same bucket before we reach it.
        const value = entry(store.getState()[field] ?? emptyRecord, id)
        if (Object.is(subscription.value, value)) {
          continue
        }
        subscription.value = value
        try {
          subscription.listener()
        } catch (error) {
          console.error('Store record observer failed', error)
        }
      }
    }
  })
  return { byId, unsubscribe }
}

export function subscribeRecordEntry<K extends string, T extends Record<K, KeyedSnapshot>>(
  store: Store<T>,
  field: K,
  id: string,
  listener: () => void
): () => void {
  const subscription = { listener, value: entry(store.getState()[field] ?? emptyRecord, id) }
  let fields = fieldsByStore.get(store)
  if (!fields) {
    fieldsByStore.set(store, (fields = new Map()))
  }
  let route = fields.get(field)
  if (!route) {
    fields.set(field, (route = watchField(store, field)))
  }
  let bucket = route.byId.get(id)
  if (!bucket) {
    route.byId.set(id, (bucket = new Set()))
  }
  bucket.add(subscription)
  return () => {
    subscription.value = undefined
    if (!bucket.delete(subscription) || bucket.size > 0) {
      return
    }
    route.byId.delete(id)
    if (route.byId.size === 0) {
      route.unsubscribe()
      fields.delete(field)
    }
  }
}
