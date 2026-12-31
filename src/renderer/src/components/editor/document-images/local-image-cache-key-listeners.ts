import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'

type KeyEntry = {
  listeners: Set<() => void>
  retryRevision: number
  readContact?: RuntimeHostContact
}

const keyListeners = new Map<string, KeyEntry>()

export function noteLocalImageReadContact(key: string): void {
  const entry = keyListeners.get(key)
  const [environmentId] = key.split('\0', 1)
  if (entry && environmentId !== 'client') {
    entry.readContact = readRuntimeHostContact(environmentId)
  }
}

/** Whether a shown image's last read began on the host's current connection. */
export function wasLocalImageReadOnThisContact(key: string): boolean {
  const contact = keyListeners.get(key)?.readContact
  return contact !== undefined && !runtimeHostContactRegainedSince(contact, key.split('\0', 1)[0])
}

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
