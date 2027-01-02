import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import type { DiffContent, FileContent } from './editor-panel-content-types'

const MAX_CACHED_FILES = 48
const MAX_CACHED_DIFFS = 32
const MAX_CACHED_CHARS = 512_000

const cachedFileContents = new Map<string, FileContent>()
const cachedDiffContents = new Map<string, DiffContent>()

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

function dropClosedContents(openFiles: readonly OpenFile[]): void {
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
}

// Closing the last file unmounts the panel before it can sync, which would keep that file's text.
subscribeAppStoreKeys(['openFiles'], () => dropClosedContents(useAppStore.getState().openFiles))

export function syncEditorPanelContentCache(
  fileContents: Record<string, FileContent>,
  diffContents: Record<string, DiffContent>,
  openFiles: readonly OpenFile[]
): void {
  const openIds = openFileIndex(openFiles)
  dropClosedContents(openFiles)
  for (const id of Object.keys(fileContents)) {
    const entry = fileContents[id]
    if (
      openIds.has(id) &&
      !entry.loadError &&
      !entry.mediaUrl &&
      entry.content.length <= MAX_CACHED_CHARS
    ) {
      setWithLRU(cachedFileContents, id, entry, MAX_CACHED_FILES)
    }
  }
  for (const id of Object.keys(diffContents)) {
    const entry = diffContents[id]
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
