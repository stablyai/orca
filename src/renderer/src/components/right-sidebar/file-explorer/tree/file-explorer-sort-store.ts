import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import {
  DEFAULT_FILE_EXPLORER_SORT_ORDER,
  fileExplorerSortOrdersEqual,
  isTimeSortBy,
  sanitizeFileExplorerSortOrder,
  type FileExplorerSortBy,
  type FileExplorerSortOrder
} from '../../../../../../shared/file-listing/file-explorer-sort'
import type { DirCache } from './file-explorer-types'

const SORT_ORDER_STORAGE_KEY = 'orca.fileExplorer.sortOrder'

const listeners = new Set<() => void>()
let cachedSortOrder: FileExplorerSortOrder | null = null
let hasUnsavedSortOrder = false
let lastObservedRawStorage: string | null | undefined

function tryReadRawStoredSortOrder(): { raw: string | null; value: FileExplorerSortOrder } | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    const raw = window.localStorage.getItem(SORT_ORDER_STORAGE_KEY)
    if (!raw) {
      return { raw, value: DEFAULT_FILE_EXPLORER_SORT_ORDER }
    }
    return { raw, value: sanitizeFileExplorerSortOrder(JSON.parse(raw)) }
  } catch {
    return null
  }
}

function readStoredSortOrder(): FileExplorerSortOrder {
  const stored = tryReadRawStoredSortOrder()
  if (!stored) {
    return DEFAULT_FILE_EXPLORER_SORT_ORDER
  }
  lastObservedRawStorage = stored.raw
  return stored.value
}

function getSnapshot(): FileExplorerSortOrder {
  if (cachedSortOrder === null) {
    cachedSortOrder = readStoredSortOrder()
  }
  return cachedSortOrder
}

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

function syncFromStorageIfChanged(): void {
  const stored = tryReadRawStoredSortOrder()
  if (!stored) {
    return
  }
  // Preserve an unsaved in-memory preference unless another window actually changed storage.
  if (hasUnsavedSortOrder && stored.raw === lastObservedRawStorage) {
    return
  }
  lastObservedRawStorage = stored.raw
  hasUnsavedSortOrder = false
  if (!fileExplorerSortOrdersEqual(getSnapshot(), stored.value)) {
    cachedSortOrder = stored.value
    emitChange()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  syncFromStorageIfChanged()
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== SORT_ORDER_STORAGE_KEY) {
      return
    }
    syncFromStorageIfChanged()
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

export function getFileExplorerSortOrder(): FileExplorerSortOrder {
  return getSnapshot()
}

export function setFileExplorerSortOrder(next: FileExplorerSortOrder): void {
  const sanitized = sanitizeFileExplorerSortOrder(next)
  if (fileExplorerSortOrdersEqual(getSnapshot(), sanitized)) {
    return
  }
  cachedSortOrder = sanitized
  if (typeof window !== 'undefined') {
    const serialized = JSON.stringify(sanitized)
    try {
      window.localStorage.setItem(SORT_ORDER_STORAGE_KEY, serialized)
      lastObservedRawStorage = serialized
      hasUnsavedSortOrder = false
    } catch {
      // Storage quota or restricted contexts still apply the in-memory preference.
      hasUnsavedSortOrder = true
    }
  }
  emitChange()
}

export function resetFileExplorerSortOrderCacheForTests(): void {
  cachedSortOrder = null
  hasUnsavedSortOrder = false
  lastObservedRawStorage = undefined
}

export function useFileExplorerSortOrder(): [
  FileExplorerSortOrder,
  (next: FileExplorerSortOrder) => void
] {
  const sortOrder = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => DEFAULT_FILE_EXPLORER_SORT_ORDER
  )
  const setSortOrder = useCallback((next: FileExplorerSortOrder) => {
    setFileExplorerSortOrder(next)
  }, [])
  return [sortOrder, setSortOrder]
}

function hasEffectiveSortTimestamp(
  child: { mtimeMs?: number; birthtimeMs?: number },
  sortBy: FileExplorerSortBy
): boolean {
  if (sortBy === 'created') {
    return (child.birthtimeMs !== undefined && child.birthtimeMs > 0) || child.mtimeMs !== undefined
  }
  return child.mtimeMs !== undefined
}

/** Triggers one quiet refresh if time sort activates while cached directories lack timestamps. */
export function useFileExplorerSortTimestampRefresh(
  sortBy: FileExplorerSortBy,
  displayRootPath: string | null,
  dirCache: Readonly<Record<string, DirCache>>,
  refreshTree: () => Promise<unknown>
): void {
  const attemptedPathsRef = useRef<Set<string>>(new Set())
  const hadTimestampsRef = useRef<Set<string>>(new Set())
  const lastRootRef = useRef<string | null>(null)
  useEffect(() => {
    if (lastRootRef.current !== displayRootPath) {
      lastRootRef.current = displayRootPath
      attemptedPathsRef.current.clear()
      hadTimestampsRef.current.clear()
    }
    if (!isTimeSortBy(sortBy) || !displayRootPath) {
      return
    }
    let needsRefresh = false
    for (const [dirPath, entry] of Object.entries(dirCache)) {
      if (entry.children.length === 0) {
        continue
      }
      const anyWithTimestamp = entry.children.some((child) =>
        hasEffectiveSortTimestamp(child, sortBy)
      )
      const allWithTimestamp =
        anyWithTimestamp &&
        entry.children.every((child) => hasEffectiveSortTimestamp(child, sortBy))
      if (anyWithTimestamp) {
        hadTimestampsRef.current.add(dirPath)
      } else if (hadTimestampsRef.current.has(dirPath)) {
        // A metadata-free refresh replaced a timestamped/partial listing; allow backfilling again.
        hadTimestampsRef.current.delete(dirPath)
        attemptedPathsRef.current.delete(dirPath)
      }
      if (allWithTimestamp) {
        attemptedPathsRef.current.delete(dirPath)
      } else if (!attemptedPathsRef.current.has(dirPath)) {
        attemptedPathsRef.current.add(dirPath)
        needsRefresh = true
      }
    }
    if (needsRefresh) {
      void refreshTree()
    }
  }, [dirCache, displayRootPath, sortBy, refreshTree])
}
