import { createListenerSet } from '../../../../../src/shared/collections/listener-set'

/** Listeners for a keyed store: a row follows one key, so a write to another key never wakes it;
 *  `subscribe` hears every change but `keyOnly` ones, for views over many keys. */
export function createKeyedUpdateListeners() {
  const all = createListenerSet()
  const byKey = new Map<string, Set<(changedKey?: string) => void>>()
  return {
    notify(keys: readonly string[], keyOnly = false): void {
      if (!keyOnly) {
        all.notify()
      }
      for (const key of keys) {
        byKey.get(key)?.forEach((listener) => listener())
      }
    },
    /** A single-key publication, or a reset for every keyed subscriber. */
    notifyKey(key?: string): void {
      if (key === undefined) {
        byKey.forEach((listeners) => listeners.forEach((listener) => listener()))
      } else {
        byKey.get(key)?.forEach((listener) => listener(key))
      }
    },
    subscribe: all.subscribe,
    subscribeKey(key: string, listener: (changedKey?: string) => void): () => void {
      let keyed = byKey.get(key)
      if (!keyed) {
        keyed = new Set()
        byKey.set(key, keyed)
      }
      keyed.add(listener)
      return () => {
        keyed.delete(listener)
        if (keyed.size === 0 && byKey.get(key) === keyed) {
          byKey.delete(key)
        }
      }
    }
  }
}
