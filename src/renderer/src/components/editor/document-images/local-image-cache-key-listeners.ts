const keyListeners = new Map<string, { listeners: Set<() => void>; retryRevision: number }>()

export function getLocalImageRetryRevision(key: string): number {
  return keyListeners.get(key)?.retryRevision ?? 0
}

export function listLocalImageCacheKeysWithListeners(): Iterable<string> {
  return keyListeners.keys()
}

export function hasLocalImageCacheKeyListeners(key: string): boolean {
  return keyListeners.has(key)
}

export function requestLocalImageRetry(key: string): void {
  const entry = keyListeners.get(key)
  if (entry) {
    entry.retryRevision += 1
    notifyLocalImageCacheKeyListeners(key)
  }
}

export function notifyLocalImageCacheKeyListeners(key: string): void {
  const entry = keyListeners.get(key)
  if (!entry) {
    return
  }
  for (const listener of entry.listeners) {
    listener()
  }
}

export function notifyLocalImageCacheKeysListeners(keys: Iterable<string>): void {
  for (const key of keys) {
    notifyLocalImageCacheKeyListeners(key)
  }
}

/** A retry belongs to the readers of this key and expires with the last subscription. */
export function subscribeToLocalImageCacheKey(key: string, listener: () => void): () => void {
  let entry = keyListeners.get(key)
  if (!entry) {
    entry = { listeners: new Set(), retryRevision: 0 }
    keyListeners.set(key, entry)
  }
  entry.listeners.add(listener)
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size === 0 && keyListeners.get(key) === entry) {
      keyListeners.delete(key)
    }
  }
}

export function clearLocalImageCacheKeyListeners(): void {
  keyListeners.clear()
}
