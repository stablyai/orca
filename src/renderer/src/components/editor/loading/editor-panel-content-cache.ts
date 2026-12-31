import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import type { DiffContent, FileContent } from './editor-panel-content-types'

const MAX_CACHED_FILES = 48
const MAX_CACHED_DIFFS = 32
const MAX_CACHED_CHARS = 512_000
// Cap aggregate UTF-16 character storage (~8 MiB each) so opening dozens of large files/diffs cannot pin ~80 MiB.
const MAX_TOTAL_CACHED_FILE_CHARS = 4_000_000
const MAX_TOTAL_CACHED_DIFF_CHARS = 4_000_000

const cachedFileContents = new Map<string, FileContent>()
const cachedDiffContents = new Map<string, DiffContent>()

function fileContentChars(entry: FileContent): number {
  return entry.content.length
}

function diffContentChars(entry: DiffContent): number {
  return (entry.originalContent?.length ?? 0) + (entry.modifiedContent?.length ?? 0)
}

function evictMapToCharBudget<T>(
  map: Map<string, T>,
  getChars: (entry: T) => number,
  maxTotalChars: number
): void {
  let totalChars = 0
  for (const entry of map.values()) {
    totalChars += getChars(entry)
  }
  if (totalChars <= maxTotalChars) {
    return
  }
  for (const [key, entry] of map) {
    if (totalChars <= maxTotalChars || map.size <= 1) {
      break
    }
    map.delete(key)
    totalChars -= getChars(entry)
  }
}

const MAX_INACTIVE_STATE_FILES = 12
const MAX_INACTIVE_STATE_DIFFS = 8
const MAX_INACTIVE_STATE_CHARS = 4_000_000

/** Builds the set of tab ids whose content must stay in React state (active, dirty, or live-tail). */
export function buildProtectedEditorContentIds(
  openFiles: readonly OpenFile[],
  activeFileId: string | null | undefined,
  activeContentFileId: string | null | undefined
): Set<string> {
  const protectedIds = new Set<string>()
  if (activeFileId) {
    protectedIds.add(activeFileId)
  }
  if (activeContentFileId) {
    protectedIds.add(activeContentFileId)
  }
  for (const file of openFiles) {
    if (file.isDirty === true || file.liveTail === true) {
      protectedIds.add(file.id)
    }
  }
  return protectedIds
}

export function pruneInactiveFileContents(
  prev: Record<string, FileContent>,
  protectedIds: ReadonlySet<string>
): Record<string, FileContent> {
  return pruneInactiveEditorContentRecord(
    prev,
    protectedIds,
    fileContentChars,
    MAX_INACTIVE_STATE_FILES,
    MAX_INACTIVE_STATE_CHARS
  )
}

export function pruneInactiveDiffContents(
  prev: Record<string, DiffContent>,
  protectedIds: ReadonlySet<string>
): Record<string, DiffContent> {
  return pruneInactiveEditorContentRecord(
    prev,
    protectedIds,
    diffContentChars,
    MAX_INACTIVE_STATE_DIFFS,
    MAX_INACTIVE_STATE_CHARS
  )
}

/** Evicts oldest inactive entries beyond the count or aggregate UTF-16 char budget; returns `prev` unchanged when already within bounds. */
function pruneInactiveEditorContentRecord<T>(
  prev: Record<string, T>,
  protectedIds: ReadonlySet<string>,
  getChars: (entry: T) => number,
  maxInactiveEntries: number,
  maxInactiveChars: number
): Record<string, T> {
  const inactiveKeys: string[] = []
  let inactiveChars = 0
  for (const key of Object.keys(prev)) {
    if (protectedIds.has(key)) {
      continue
    }
    inactiveKeys.push(key)
    inactiveChars += getChars(prev[key])
  }
  if (inactiveKeys.length <= maxInactiveEntries && inactiveChars <= maxInactiveChars) {
    return prev
  }
  const toDelete = new Set<string>()
  let remainingCount = inactiveKeys.length
  let remainingChars = inactiveChars
  for (const key of inactiveKeys) {
    if (remainingCount <= maxInactiveEntries && remainingChars <= maxInactiveChars) {
      break
    }
    toDelete.add(key)
    remainingCount -= 1
    remainingChars -= getChars(prev[key])
  }
  if (toDelete.size === 0) {
    return prev
  }
  const next: Record<string, T> = {}
  for (const key of Object.keys(prev)) {
    if (!toDelete.has(key)) {
      next[key] = prev[key]
    }
  }
  return next
}

/** Returns `prev` unchanged when every key is still open, avoiding wasted re-renders on `openFiles` churn. */
export function pruneClosedRecordEntries<T>(
  prev: Record<string, T>,
  allowedKeys: ReadonlyMap<string, OpenFile>
): Record<string, T> {
  if (Object.keys(prev).every((key) => allowedKeys.has(key))) {
    return prev
  }
  return Object.fromEntries(Object.entries(prev).filter(([key]) => allowedKeys.has(key)))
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
  openFiles: readonly OpenFile[],
  activeFileId?: string | null
): void {
  const openIds = openFileIndex(openFiles)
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
  for (const id of Object.keys(fileContents)) {
    const entry = fileContents[id]
    if (
      openIds.has(id) &&
      !entry.loadError &&
      !entry.mediaUrl &&
      entry.content.length <= MAX_CACHED_CHARS &&
      (cachedFileContents.get(id) !== entry || id === activeFileId)
    ) {
      setWithLRU(cachedFileContents, id, entry, MAX_CACHED_FILES)
    }
  }
  if (activeFileId && cachedFileContents.has(activeFileId)) {
    const active = cachedFileContents.get(activeFileId)!
    setWithLRU(cachedFileContents, activeFileId, active, MAX_CACHED_FILES)
  }
  evictMapToCharBudget(cachedFileContents, fileContentChars, MAX_TOTAL_CACHED_FILE_CHARS)

  for (const id of Object.keys(diffContents)) {
    const entry = diffContents[id]
    if (entry.loadError) {
      // A failed read must not seed a remount, and the last good diff is no longer current.
      cachedDiffContents.delete(id)
      continue
    }
    const size = diffContentChars(entry)
    if (
      openIds.has(id) &&
      size <= MAX_CACHED_CHARS &&
      (cachedDiffContents.get(id) !== entry || id === activeFileId)
    ) {
      setWithLRU(cachedDiffContents, id, entry, MAX_CACHED_DIFFS)
    }
  }
  if (activeFileId && cachedDiffContents.has(activeFileId)) {
    const active = cachedDiffContents.get(activeFileId)!
    setWithLRU(cachedDiffContents, activeFileId, active, MAX_CACHED_DIFFS)
  }
  evictMapToCharBudget(cachedDiffContents, diffContentChars, MAX_TOTAL_CACHED_DIFF_CHARS)
}
