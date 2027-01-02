import { useSyncExternalStore } from 'react'
import type { SavedThread, SidebarThread } from '../thread-record'
import type { ThreadRecords } from './thread-sort'

const STORAGE_KEY = 'orca:unifiedThreads:pinned'

let cacheLoaded = false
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
  cacheLoaded = true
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
  if (!cacheLoaded) {
    cacheLoaded = true
    cachedKeys = parsePinnedKeys(readStorageRaw())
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

function provisionalTerminalPinKey(record: SavedThread | undefined): string | null {
  if (!record || record.chat || !record.provider || !record.pane) {
    return null
  }
  return `history:${JSON.stringify([record.host, record.workspace, 'terminal', record.agent, record.pane])}`
}

export function threadPinMatchKeys(thread: SidebarThread, records?: ThreadRecords): string[] {
  const record = thread.saved ?? records?.get(thread.paneKey)
  const keys = new Set<string>([threadPinKey(thread, records), thread.paneKey])
  const provisional = provisionalTerminalPinKey(record)
  if (provisional) {
    keys.add(provisional)
  }
  if (thread.saved?.pane) {
    keys.add(thread.saved.pane)
  }
  if (thread.tabPaneKey) {
    keys.add(thread.tabPaneKey)
  }
  const recorded = records?.get(thread.paneKey)
  if (recorded?.pane) {
    keys.add(recorded.pane)
  }
  return [...keys].filter(Boolean)
}

/** Upgrades provisional pane/history pins once a live pane learns its provider session key. */
export function migratePinnedThreads(
  threads: readonly SidebarThread[],
  records?: ThreadRecords
): void {
  const current = getPinnedThreadKeys()
  if (current.size === 0) {
    return
  }
  let next: Set<string> | null = null
  for (const thread of threads) {
    const canonical = threadPinKey(thread, records)
    if (!canonical || current.has(canonical)) {
      continue
    }
    const aliases = threadPinMatchKeys(thread, records).filter(
      (key) => key !== canonical && current.has(key)
    )
    if (aliases.length === 0) {
      continue
    }
    next ??= new Set(current)
    for (const alias of aliases) {
      next.delete(alias)
    }
    next.add(canonical)
  }
  if (next) {
    writeStorageKeys(next)
  }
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
      cacheLoaded = false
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
  cacheLoaded = false
  cachedKeys = new Set()
  listeners.clear()
}
