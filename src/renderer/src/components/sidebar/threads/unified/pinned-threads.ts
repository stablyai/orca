import { useSyncExternalStore } from 'react'
import type { SidebarThread } from '../thread-record'
import type { ThreadRecords } from './thread-sort'

const STORAGE_KEY = 'orca:unifiedThreads:pinned'

let lastStorageRaw: string | null | undefined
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
  cachedKeys = keys
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, raw)
    lastStorageRaw = raw
  } catch {
    // Keep the in-memory set when storage is unavailable or full.
  }
  for (const listener of listeners) {
    listener()
  }
}

export function getPinnedThreadKeys(): ReadonlySet<string> {
  const raw = readStorageRaw()
  if (lastStorageRaw === undefined || raw !== lastStorageRaw) {
    lastStorageRaw = raw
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

/** Stable pin identity across live pane close and Done/restore transitions. */
export function threadPinKey(thread: SidebarThread, records?: ThreadRecords): string {
  const record = thread.saved ?? records?.get(thread.paneKey)
  return record ? `history:${record.key}` : thread.paneKey
}

export function threadPinMatchKeys(thread: SidebarThread, records?: ThreadRecords): string[] {
  const keys = new Set<string>([threadPinKey(thread, records), thread.paneKey])
  if (thread.saved?.pane) {
    keys.add(thread.saved.pane)
  }
  if (thread.tabPaneKey) {
    keys.add(thread.tabPaneKey)
  }
  const record = records?.get(thread.paneKey)
  if (record?.pane) {
    keys.add(record.pane)
  }
  return [...keys].filter(Boolean)
}

export function isSidebarThreadPinned(
  thread: SidebarThread,
  pinnedKeys: ReadonlySet<string>,
  records?: ThreadRecords
): boolean {
  return threadPinMatchKeys(thread, records).some((key) => pinnedKeys.has(key))
}

export function toggleSidebarThreadPin(thread: SidebarThread, records?: ThreadRecords): boolean {
  const canonical = threadPinKey(thread, records)
  if (!canonical) {
    return false
  }
  const next = new Set(getPinnedThreadKeys())
  let removed = false
  for (const key of threadPinMatchKeys(thread, records)) {
    if (next.delete(key)) {
      removed = true
    }
  }
  if (!removed) {
    next.add(canonical)
  }
  writeStorageKeys(next)
  return !removed
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      lastStorageRaw = undefined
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
  lastStorageRaw = undefined
  cachedKeys = new Set()
  listeners.clear()
}
