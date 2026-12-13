import { useCallback, useSyncExternalStore } from 'react'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'

const SELECTED_ROOT_STORAGE_KEY = 'orca.fileExplorer.botSelectedRoot'
const FOLDERS_COLLAPSED_STORAGE_KEY = 'orca.fileExplorer.botFoldersCollapsed'

const listeners = new Set<() => void>()
let cachedSelectedRoots: Record<string, string> | null = null
let cachedSectionCollapsed: boolean | null = null

function readSelectedRoots(): Record<string, string> {
  if (typeof window === 'undefined') {
    return {}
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
    return {}
  }
}

function readSectionCollapsed(): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  try {
    return window.localStorage.getItem(FOLDERS_COLLAPSED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function getSelectedRootsSnapshot(): Record<string, string> {
  if (cachedSelectedRoots === null) {
    cachedSelectedRoots = readSelectedRoots()
  }
  return cachedSelectedRoots
}

function getSectionCollapsedSnapshot(): boolean {
  if (cachedSectionCollapsed === null) {
    cachedSectionCollapsed = readSectionCollapsed()
  }
  return cachedSectionCollapsed
}

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === SELECTED_ROOT_STORAGE_KEY) {
      cachedSelectedRoots = readSelectedRoots()
      emitChange()
    } else if (event.key === FOLDERS_COLLAPSED_STORAGE_KEY) {
      cachedSectionCollapsed = readSectionCollapsed()
      emitChange()
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage)
  }
  return () => {
    listeners.delete(listener)
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage)
    }
  }
}

export function setBotExplorerSelectedFolder(botId: string, folderPath: string | null): void {
  if (!botId) {
    return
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
    } catch {
      // Keep in-memory selection if storage is unavailable.
    }
  }
  emitChange()
}

export function setBotManagedFoldersSectionCollapsed(collapsed: boolean): void {
  if (getSectionCollapsedSnapshot() === collapsed) {
    return
  }
  cachedSectionCollapsed = collapsed
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(FOLDERS_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0')
    } catch {
      // Keep in-memory toggle if storage is unavailable.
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
