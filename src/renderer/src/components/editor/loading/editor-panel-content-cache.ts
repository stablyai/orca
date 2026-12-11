import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { setWithLRU } from '../model-lifetime/retention/editor-view-state-cache'
import type { DiffContent, FileContent } from './editor-panel-content-types'

const MAX_CACHED_FILES = 48
const MAX_CACHED_DIFFS = 32
const MAX_CACHED_CHARS = 512_000
const MAX_PANEL_STATE_ENTRIES = 12
const MAX_PANEL_STATE_CHARS = 4_000_000

const cachedFileContents = new Map<string, FileContent>()
const cachedDiffContents = new Map<string, DiffContent>()

/** Returns `prev` unchanged when every key is still open, avoiding wasted re-renders on `openFiles` churn. */
export function pruneClosedRecordEntries<T>(
  prev: Record<string, T>,
  allowedKeys: ReadonlySet<string>
): Record<string, T> {
  let hasRemoved = false
  for (const key of Object.keys(prev)) {
    if (!allowedKeys.has(key)) {
      hasRemoved = true
      break
    }
  }
  if (!hasRemoved) {
    return prev
  }
  const next: Record<string, T> = {}
  for (const [key, value] of Object.entries(prev)) {
    if (allowedKeys.has(key)) {
      next[key] = value
    }
  }
  return next
}

/** Keeps the active tab plus a bounded number/size of recent inactive entries in panel React state. */
export function boundPanelContentRecord<T>(
  prev: Record<string, T>,
  activeKey: string | null,
  sizeOf: (entry: T) => number
): Record<string, T> {
  const keys = Object.keys(prev)
  if (keys.length <= 1) {
    return prev
  }
  let totalChars = 0
  for (const key of keys) {
    totalChars += sizeOf(prev[key])
  }
  if (keys.length <= MAX_PANEL_STATE_ENTRIES && totalChars <= MAX_PANEL_STATE_CHARS) {
    return prev
  }
  const next: Record<string, T> = { ...prev }
  let count = keys.length
  for (const key of keys) {
    if (count <= MAX_PANEL_STATE_ENTRIES && totalChars <= MAX_PANEL_STATE_CHARS) {
      break
    }
    if (key === activeKey) {
      continue
    }
    totalChars -= sizeOf(next[key])
    delete next[key]
    count--
  }
  return count === keys.length ? prev : next
}

export function seedCachedFileContents(
  openFiles: readonly OpenFile[]
): Record<string, FileContent> {
  const seeded: Record<string, FileContent> = {}
  for (const file of openFiles) {
    const entry = cachedFileContents.get(file.id)
    if (entry) {
      // Mark stale so the active loader silently revalidates without flashing "Loading...".
      seeded[file.id] = { ...entry, isStale: true }
    }
  }
  return seeded
}

export function seedCachedDiffContents(
  openFiles: readonly OpenFile[]
): Record<string, DiffContent> {
  const seeded: Record<string, DiffContent> = {}
  for (const file of openFiles) {
    const entry = cachedDiffContents.get(file.id)
    if (entry) {
      seeded[file.id] = { ...entry, isStale: true }
    }
  }
  return seeded
}

export function syncEditorPanelContentCache(
  fileContents: Record<string, FileContent>,
  diffContents: Record<string, DiffContent>,
  openFiles: readonly OpenFile[]
): void {
  const openIds = new Set(openFiles.map((file) => file.id))
  for (const key of cachedFileContents.keys()) {
    if (!openIds.has(key)) {
      cachedFileContents.delete(key)
    }
  }
  for (const key of cachedDiffContents.keys()) {
    if (!openIds.has(key)) {
      cachedDiffContents.delete(key)
    }
  }
  for (const [id, entry] of Object.entries(fileContents)) {
    if (
      openIds.has(id) &&
      !entry.loadError &&
      !entry.mediaUrl &&
      entry.content.length <= MAX_CACHED_CHARS
    ) {
      setWithLRU(cachedFileContents, id, entry, MAX_CACHED_FILES)
    }
  }
  for (const [id, entry] of Object.entries(diffContents)) {
    if (entry.loadError) {
      // A failed read must not seed a remount, and the last good diff is no longer current.
      cachedDiffContents.delete(id)
      continue
    }
    const size = (entry.originalContent?.length ?? 0) + (entry.modifiedContent?.length ?? 0)
    if (openIds.has(id) && size <= MAX_CACHED_CHARS) {
      setWithLRU(cachedDiffContents, id, entry, MAX_CACHED_DIFFS)
    }
  }
}
