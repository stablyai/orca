import { useCallback, useSyncExternalStore } from 'react'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'

const SELECTED_ROOT_STORAGE_KEY = 'orca.fileExplorer.botSelectedRoot'
const FOLDERS_COLLAPSED_STORAGE_KEY = 'orca.fileExplorer.botFoldersCollapsed'

const listeners = new Set<() => void>()
let cachedSelectedRoots: Record<string, string> | null = null
let cachedSectionCollapsed: boolean | null = null
let selectedRootsPersistDirty = false
let sectionCollapsedPersistDirty = false

function tryReadSelectedRoots(): Record<string, string> | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    const raw = window.localStorage.getItem(SELECTED_ROOT_STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    const clean: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof key === 'string' && key && typeof value === 'string' && value.trim()) {
        clean[key] = value
      }
    }
    return clean
  } catch {
    return null
  }
}

function tryReadSectionCollapsed(): boolean | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    return window.localStorage.getItem(FOLDERS_COLLAPSED_STORAGE_KEY) === '1'
  } catch {
    return null
  }
}

function refreshSelectedRootsFromStorage(): void {
  const stored = tryReadSelectedRoots()
  if (stored !== null) {
    cachedSelectedRoots = stored
    selectedRootsPersistDirty = false
  }
}

function refreshSectionCollapsedFromStorage(): void {
  const stored = tryReadSectionCollapsed()
  if (stored !== null) {
    cachedSectionCollapsed = stored
    sectionCollapsedPersistDirty = false
  }
}

function getSelectedRootsSnapshot(): Record<string, string> {
  if (cachedSelectedRoots === null) {
    cachedSelectedRoots = tryReadSelectedRoots() ?? {}
  }
  return cachedSelectedRoots
}

function getSectionCollapsedSnapshot(): boolean {
  if (cachedSectionCollapsed === null) {
    cachedSectionCollapsed = tryReadSectionCollapsed() ?? false
  }
  return cachedSectionCollapsed
}

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

function onStorageEvent(event: StorageEvent): void {
  if (event.key === null || event.key === SELECTED_ROOT_STORAGE_KEY) {
    refreshSelectedRootsFromStorage()
    emitChange()
  }
  if (event.key === null || event.key === FOLDERS_COLLAPSED_STORAGE_KEY) {
    refreshSectionCollapsedFromStorage()
    emitChange()
  }
}

function subscribe(listener: () => void): () => void {
  const wasEmpty = listeners.size === 0
  listeners.add(listener)
  if (wasEmpty) {
    if (!selectedRootsPersistDirty) {
      refreshSelectedRootsFromStorage()
    }
    if (!sectionCollapsedPersistDirty) {
      refreshSectionCollapsedFromStorage()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onStorageEvent)
    }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorageEvent)
    }
  }
}

export function setBotExplorerSelectedFolder(botId: string, folderPath: string | null): void {
  if (!botId) {
    return
  }
  if (listeners.size === 0 && !selectedRootsPersistDirty) {
    refreshSelectedRootsFromStorage()
  }
  const prev = getSelectedRootsSnapshot()
  const current = prev[botId] ?? null
  if (current === folderPath) {
    return
  }
  const next = { ...prev }
  if (folderPath) {
    next[botId] = folderPath
  } else {
    delete next[botId]
  }
  cachedSelectedRoots = next
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SELECTED_ROOT_STORAGE_KEY, JSON.stringify(next))
      selectedRootsPersistDirty = false
    } catch {
      // Keep in-memory selection if storage is unavailable.
      selectedRootsPersistDirty = true
    }
  }
  emitChange()
}

export function setBotManagedFoldersSectionCollapsed(collapsed: boolean): void {
  if (listeners.size === 0 && !sectionCollapsedPersistDirty) {
    refreshSectionCollapsedFromStorage()
  }
  if (getSectionCollapsedSnapshot() === collapsed) {
    return
  }
  cachedSectionCollapsed = collapsed
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(FOLDERS_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0')
      sectionCollapsedPersistDirty = false
    } catch {
      // Keep in-memory toggle if storage is unavailable.
      sectionCollapsedPersistDirty = true
    }
  }
  emitChange()
}

/** Resolves the stored selection against the bot's current managed folders; falls back to null (bot home). */
export function resolveBotSelectedManagedFolder(
  storedPath: string | null,
  managedFolders: readonly string[]
): string | null {
  if (!storedPath || managedFolders.length === 0) {
    return null
  }
  const storedKey = normalizeRuntimePathForComparison(storedPath)
  return (
    managedFolders.find((folder) => normalizeRuntimePathForComparison(folder) === storedKey) ?? null
  )
}

export function useBotExplorerSelectedFolder(
  botId: string | null,
  managedFolders: readonly string[]
): [string | null, (folderPath: string | null) => void] {
  const roots = useSyncExternalStore(subscribe, getSelectedRootsSnapshot, () => ({}))
  const stored = botId ? (roots[botId] ?? null) : null
  const selected = resolveBotSelectedManagedFolder(stored, managedFolders)
  const setSelected = useCallback(
    (folderPath: string | null) => {
      if (botId) {
        setBotExplorerSelectedFolder(botId, folderPath)
      }
    },
    [botId]
  )
  return [selected, setSelected]
}

export function useBotManagedFoldersSectionCollapsed(): [boolean, (collapsed: boolean) => void] {
  const collapsed = useSyncExternalStore(subscribe, getSectionCollapsedSnapshot, () => false)
  const setCollapsed = useCallback((next: boolean) => {
    setBotManagedFoldersSectionCollapsed(next)
  }, [])
  return [collapsed, setCollapsed]
}
