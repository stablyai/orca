import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../../../shared/collections/listener-set'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'

export type ExplorerLinkedFolders = ReadonlyMap<string, readonly string[]>

// Why shared with the editor watch: main keeps one listener per window and folder, so one owner must count both uses.
let linkedFolders: ExplorerLinkedFolders = new Map()
const listeners = createListenerSet()
const getSnapshot = (): ExplorerLinkedFolders => linkedFolders

/** Symlinked folders the File Explorer shows expanded, for one local workspace. */
export function setExplorerLinkedFolders(worktreeId: string, paths: readonly string[]): void {
  if (paths.length === 0 && !linkedFolders.has(worktreeId)) {
    return
  }
  const next = new Map(linkedFolders)
  if (paths.length === 0) {
    next.delete(worktreeId)
  } else {
    next.set(worktreeId, paths)
  }
  linkedFolders = next
  listeners.notify()
}

export function useExplorerLinkedFolders(): ExplorerLinkedFolders {
  return useSyncExternalStore(listeners.subscribe, getSnapshot, getSnapshot)
}

export function isExplorerLinkedFolder(worktreeId: string, path: string): boolean {
  const key = normalizeRuntimePathForComparison(path)
  return (
    linkedFolders
      .get(worktreeId)
      ?.some((linked) => normalizeRuntimePathForComparison(linked) === key) ?? false
  )
}
