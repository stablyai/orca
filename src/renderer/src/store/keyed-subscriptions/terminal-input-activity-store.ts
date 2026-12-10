import { KeyedEntityStore } from './keyed-entity-store'

type StoreKeySource = { getState?: unknown }

const storesByOwner = new WeakMap<object, KeyedEntityStore<number>>()
let boundAppStore: StoreKeySource | null = null

function ownerKey(store: StoreKeySource): object {
  return typeof store.getState === 'function' ? store.getState : store
}

export function bindAppTerminalInputActivityStore(store: StoreKeySource): void {
  boundAppStore = store
}

export function terminalInputActivityStoreFor(store: StoreKeySource): KeyedEntityStore<number> {
  const key = ownerKey(store)
  let keyed = storesByOwner.get(key)
  if (!keyed) {
    keyed = new KeyedEntityStore<number>()
    storesByOwner.set(key, keyed)
  }
  return keyed
}

export function getAppTerminalInputActivityStore(): KeyedEntityStore<number> | null {
  return boundAppStore ? terminalInputActivityStoreFor(boundAppStore) : null
}

/** Monotonic per-pane input stamp write that wakes zero global store subscribers. */
export function recordKeyedTerminalInput(
  store: StoreKeySource,
  paneKey: string,
  timestamp: number
): boolean {
  if (!paneKey || !Number.isFinite(timestamp)) {
    return false
  }
  const keyed = terminalInputActivityStoreFor(store)
  const current = keyed.get(paneKey)
  if (current !== undefined && current >= timestamp) {
    return false
  }
  return keyed.set(paneKey, timestamp)
}

export function readKeyedTerminalInputAt(
  stored: Record<string, number | undefined>,
  paneKey: string,
  store: StoreKeySource | null = boundAppStore
): number | undefined {
  const keyedAt = store ? terminalInputActivityStoreFor(store).get(paneKey) : undefined
  const storedAt = stored[paneKey]
  if (keyedAt === undefined) {
    return storedAt
  }
  if (storedAt === undefined) {
    return keyedAt
  }
  return keyedAt > storedAt ? keyedAt : storedAt
}

export function mergeKeyedTerminalInputActivity(
  stored: Record<string, number | undefined>,
  store: StoreKeySource | null = boundAppStore
): Record<string, number | undefined> {
  const keyed = store ? terminalInputActivityStoreFor(store) : null
  if (!keyed || keyed.size === 0) {
    return stored
  }
  let next: Record<string, number | undefined> | null = null
  for (const [paneKey, at] of keyed.entries()) {
    const storedAt = stored[paneKey]
    if (storedAt !== undefined && storedAt >= at) {
      continue
    }
    next ??= { ...stored }
    next[paneKey] = at
  }
  return next ?? stored
}
