import { useSyncExternalStore } from 'react'

const STORAGE_KEY = 'orca:unifiedThreads:pinned'

let cachedRaw: string | null | undefined
let cachedKeys: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function parsePinnedKeys(raw: string | null): ReadonlySet<string> {
  if (!raw) {
    return new Set()
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return new Set()
    }
    return new Set(parsed.filter((item): item is string => typeof item === 'string' && item !== ''))
  } catch {
    return new Set()
  }
}

function readStorageRaw(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

function writeStorageKeys(keys: ReadonlySet<string>): void {
  const raw = JSON.stringify([...keys])
  cachedRaw = raw
  cachedKeys = keys
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, raw)
  } catch {
    // Keep the in-memory set when storage is unavailable or full.
  }
  for (const listener of listeners) {
    listener()
  }
}

export function getPinnedThreadKeys(): ReadonlySet<string> {
  const raw = readStorageRaw()
  if (raw !== cachedRaw) {
    cachedRaw = raw
    cachedKeys = parsePinnedKeys(raw)
  }
  return cachedKeys
}

export function isThreadPinned(paneKey: string): boolean {
  return getPinnedThreadKeys().has(paneKey)
}

export function togglePinnedThread(paneKey: string): boolean {
  if (!paneKey) {
    return false
  }
  const next = new Set(getPinnedThreadKeys())
  const pinned = !next.delete(paneKey)
  if (pinned) {
    next.add(paneKey)
  }
  writeStorageKeys(next)
  return pinned
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      cachedRaw = undefined
      listener()
    }
  }
  globalThis.addEventListener?.('storage', onStorage)
  return () => {
    listeners.delete(listener)
    globalThis.removeEventListener?.('storage', onStorage)
  }
}

export function usePinnedThreadKeys(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getPinnedThreadKeys, getPinnedThreadKeys)
}

export function resetPinnedThreadsCacheForTest(): void {
  cachedRaw = undefined
  cachedKeys = new Set()
  listeners.clear()
}
