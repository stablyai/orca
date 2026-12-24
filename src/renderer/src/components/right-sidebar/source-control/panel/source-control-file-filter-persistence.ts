import { useCallback, useSyncExternalStore } from 'react'

export const SOURCE_CONTROL_FILE_FILTER_STORAGE_KEY = 'orca.sourceControl.fileFilter.v1'

export type PersistedSourceControlFileFilter = {
  excludePattern: string
  excludeEnabled: boolean
}

type FileFilterStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export function createDefaultPersistedSourceControlFileFilter(): PersistedSourceControlFileFilter {
  return {
    excludePattern: '',
    excludeEnabled: true
  }
}

export function normalizePersistedSourceControlFileFilter(
  value: unknown
): PersistedSourceControlFileFilter {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    excludePattern: typeof record.excludePattern === 'string' ? record.excludePattern : '',
    excludeEnabled: typeof record.excludeEnabled === 'boolean' ? record.excludeEnabled : true
  }
}

function getRendererStorage(): FileFilterStorage | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readPersistedSourceControlFileFilter(
  storage: FileFilterStorage | null = getRendererStorage()
): PersistedSourceControlFileFilter {
  if (!storage) {
    return createDefaultPersistedSourceControlFileFilter()
  }
  try {
    const raw = storage.getItem(SOURCE_CONTROL_FILE_FILTER_STORAGE_KEY)
    return raw
      ? normalizePersistedSourceControlFileFilter(JSON.parse(raw))
      : createDefaultPersistedSourceControlFileFilter()
  } catch {
    return createDefaultPersistedSourceControlFileFilter()
  }
}

export function writePersistedSourceControlFileFilter(
  value: PersistedSourceControlFileFilter,
  storage: FileFilterStorage | null = getRendererStorage()
): boolean {
  if (!storage) {
    return false
  }
  try {
    storage.setItem(
      SOURCE_CONTROL_FILE_FILTER_STORAGE_KEY,
      JSON.stringify(normalizePersistedSourceControlFileFilter(value))
    )
    return true
  } catch {
    return false
  }
}

// Share persisted exclude rules across mounted Source Control panels (including folder cards); reread after all unmount.
let mountedValue: PersistedSourceControlFileFilter | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      mountedValue = null
    }
  }
}

function getSnapshot(): PersistedSourceControlFileFilter {
  mountedValue ??= readPersistedSourceControlFileFilter()
  return mountedValue
}

function updatePersistedFilter(
  updater: (current: PersistedSourceControlFileFilter) => PersistedSourceControlFileFilter
): void {
  const current = getSnapshot()
  const next = updater(current)
  if (
    next === current ||
    (next.excludePattern === current.excludePattern &&
      next.excludeEnabled === current.excludeEnabled)
  ) {
    return
  }
  mountedValue = next
  writePersistedSourceControlFileFilter(next)
  for (const listener of listeners) {
    listener()
  }
}

export function usePersistedSourceControlFileFilter(): {
  excludePattern: string
  excludeEnabled: boolean
  setExcludePattern: (pattern: string) => void
  setExcludeEnabled: (enabled: boolean) => void
  toggleExcludeEnabled: () => void
  clearExcludePattern: () => void
} {
  const state = useSyncExternalStore(subscribe, getSnapshot)

  const setExcludePattern = useCallback((excludePattern: string) => {
    updatePersistedFilter((current) => ({
      excludePattern,
      // Re-enable automatically when the user edits a non-empty exclude pattern while paused.
      excludeEnabled: excludePattern.trim() ? true : current.excludeEnabled
    }))
  }, [])

  const setExcludeEnabled = useCallback((excludeEnabled: boolean) => {
    updatePersistedFilter((current) => ({ ...current, excludeEnabled }))
  }, [])

  const toggleExcludeEnabled = useCallback(() => {
    updatePersistedFilter((current) => ({ ...current, excludeEnabled: !current.excludeEnabled }))
  }, [])

  const clearExcludePattern = useCallback(() => {
    updatePersistedFilter(() => createDefaultPersistedSourceControlFileFilter())
  }, [])

  return {
    excludePattern: state.excludePattern,
    excludeEnabled: state.excludeEnabled,
    setExcludePattern,
    setExcludeEnabled,
    toggleExcludeEnabled,
    clearExcludePattern
  }
}
