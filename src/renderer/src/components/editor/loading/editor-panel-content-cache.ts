import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { DiffContent, FileContent } from './editor-panel-content-types'

const MAX_CACHED_FILES = 48
const MAX_CACHED_DIFFS = 32
const MAX_CACHED_CHARS = 512_000
// Cap combined retained file and diff text at ~16 MB (~15.26 MiB) UTF-16 across both caches.
const MAX_TOTAL_CACHED_CHARS = 8_000_000

type CacheKind = 'file' | 'diff'
type CacheEntryMeta = { kind: CacheKind; id: string; chars: number }

const cachedFileContents = new Map<string, FileContent>()
const cachedDiffContents = new Map<string, DiffContent>()
const cacheOrder = new Map<string, CacheEntryMeta>()
let totalCachedChars = 0

function cacheOrderKey(kind: CacheKind, id: string): string {
  return `${kind}:${id}`
}

function cachedEntryChars(kind: CacheKind, id: string): number {
  return cacheOrder.get(cacheOrderKey(kind, id))?.chars ?? 0
}

function deleteCachedEntry(kind: CacheKind, id: string): void {
  const key = cacheOrderKey(kind, id)
  const meta = cacheOrder.get(key)
  if (!meta) {
    return
  }
  cacheOrder.delete(key)
  totalCachedChars -= meta.chars
  if (kind === 'file') {
    cachedFileContents.delete(id)
  } else {
    cachedDiffContents.delete(id)
  }
}

function evictToBudget<T>(
  map: Map<string, T>,
  kind: CacheKind,
  id: string,
  chars: number,
  maxEntries: number
): void {
  cacheOrder.set(cacheOrderKey(kind, id), { kind, id, chars })
  totalCachedChars += chars
  while (map.size > maxEntries) {
    const oldest = map.keys().next()
    if (oldest.done) {
      break
    }
    deleteCachedEntry(kind, oldest.value)
  }
  while (totalCachedChars > MAX_TOTAL_CACHED_CHARS) {
    const oldest = cacheOrder.values().next()
    if (oldest.done) {
      break
    }
    deleteCachedEntry(oldest.value.kind, oldest.value.id)
  }
}

function setCachedFile(id: string, entry: FileContent): void {
  deleteCachedEntry('file', id)
  cachedFileContents.set(id, entry)
  evictToBudget(cachedFileContents, 'file', id, entry.content.length, MAX_CACHED_FILES)
}

function setCachedDiff(id: string, entry: DiffContent, chars: number): void {
  deleteCachedEntry('diff', id)
  cachedDiffContents.set(id, entry)
  evictToBudget(cachedDiffContents, 'diff', id, chars, MAX_CACHED_DIFFS)
}

/** Returns open entries whose reference changed since `prev`, pruning closed keys from `nextPrev`. */
export function collectChangedContentEntries<T>(
  next: Record<string, T>,
  prev: Record<string, T>,
  allowedKeys: ReadonlyMap<string, OpenFile>
): { changed: Record<string, T>; nextPrev: Record<string, T> } {
  const changed: Record<string, T> = {}
  let hasClosed = false
  for (const id of Object.keys(next)) {
    if (!allowedKeys.has(id)) {
      hasClosed = true
      continue
    }
    const entry = next[id]
    if (!Object.hasOwn(prev, id) || prev[id] !== entry) {
      changed[id] = entry
    }
  }
  const nextPrev = hasClosed ? pruneClosedRecordEntries(next, allowedKeys) : next
  return { changed, nextPrev }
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
  openFiles: readonly OpenFile[]
): void {
  const openIds = openFileIndex(openFiles)
  for (const key of cachedFileContents.keys()) {
    if (!openIds.has(key)) {
      deleteCachedEntry('file', key)
    }
  }
  for (const key of cachedDiffContents.keys()) {
    if (!openIds.has(key)) {
      deleteCachedEntry('diff', key)
    }
  }
  const pendingFiles: { id: string; entry: FileContent }[] = []
  for (const id of Object.keys(fileContents)) {
    if (!openIds.has(id)) {
      continue
    }
    const entry = fileContents[id]
    if (entry.loadError || entry.mediaUrl || entry.content.length > MAX_CACHED_CHARS) {
      deleteCachedEntry('file', id)
      continue
    }
    if (entry.content.length < cachedEntryChars('file', id)) {
      deleteCachedEntry('file', id)
    }
    pendingFiles.push({ id, entry })
  }
  const pendingDiffs: { id: string; entry: DiffContent; size: number }[] = []
  for (const id of Object.keys(diffContents)) {
    const entry = diffContents[id]
    if (entry.loadError) {
      // A failed read must not seed a remount, and the last good diff is no longer current.
      deleteCachedEntry('diff', id)
      continue
    }
    if (!openIds.has(id)) {
      continue
    }
    const size = (entry.originalContent?.length ?? 0) + (entry.modifiedContent?.length ?? 0)
    if (size > MAX_CACHED_CHARS) {
      deleteCachedEntry('diff', id)
      continue
    }
    if (size < cachedEntryChars('diff', id)) {
      deleteCachedEntry('diff', id)
    }
    pendingDiffs.push({ id, entry, size })
  }
  for (const { id, entry } of pendingFiles) {
    setCachedFile(id, entry)
  }
  for (const { id, entry, size } of pendingDiffs) {
    setCachedDiff(id, entry, size)
  }
}
