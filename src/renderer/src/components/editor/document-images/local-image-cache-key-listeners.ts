const keyListeners = new Map<string, Set<() => void>>()

export function notifyLocalImageCacheKeyListeners(key: string): void {
  const listeners = keyListeners.get(key)
  if (!listeners) {
    return
  }
  for (const listener of listeners) {
    listener()
  }
}

export function notifyLocalImageCacheKeysListeners(keys: Iterable<string>): void {
  for (const key of keys) {
    notifyLocalImageCacheKeyListeners(key)
  }
}

/** Notifies only subscribers of `key` on insertion, eviction, invalidation, or grace-window expiry. */
export function subscribeToLocalImageCacheKey(key: string, listener: () => void): () => void {
  let listeners = keyListeners.get(key)
  if (!listeners) {
    listeners = new Set()
    keyListeners.set(key, listeners)
  }
  listeners.add(listener)
  return () => {
    const current = keyListeners.get(key)
    if (!current) {
      return
    }
    current.delete(listener)
    if (current.size === 0) {
      keyListeners.delete(key)
    }
  }
}

export function clearLocalImageCacheKeyListeners(): void {
  keyListeners.clear()
}
