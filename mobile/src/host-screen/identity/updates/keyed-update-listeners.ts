/** Listeners for a keyed store: a row follows one key, so a write to another key never wakes it;
 *  `subscribe` hears every change but `keyOnly` ones, for views over many keys. */
export function createKeyedUpdateListeners() {
  const all = new Set<() => void>()
  const byKey = new Map<string, Set<() => void>>()
  return {
    notify(keys: readonly string[], keyOnly = false): void {
      if (!keyOnly) {
        all.forEach((listener) => listener())
      }
      for (const key of keys) {
        byKey.get(key)?.forEach((listener) => listener())
      }
    },
    subscribe(listener: () => void): () => void {
      all.add(listener)
      return () => all.delete(listener)
    },
    subscribeKey(key: string, listener: () => void): () => void {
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
