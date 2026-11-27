import type { Dispatch, SetStateAction } from 'react'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { DirCache } from '../tree/file-explorer-types'
import { isPathEqualOrDescendant } from '../navigation/file-explorer-paths'
import { useAppStore } from '@/store/index'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { canonicalizeFileExplorerWatchPath } from './file-explorer-watch-path'

// dirCache is component-local; accept its setter without coupling the watch effect to Zustand (design §5.2).

export function createSubtreeMatcher(
  paths: ReadonlySet<string>
): (candidatePath: string) => boolean {
  const normalizedRoots = new Set([...paths].map(normalizeRuntimePathForComparison))
  return (candidatePath) => {
    const candidate = normalizeRuntimePathForComparison(candidatePath)
    if (normalizedRoots.has(candidate)) {
      return true
    }
    if (candidate.startsWith('/') && normalizedRoots.has('/')) {
      return true
    }
    for (
      let index = candidate.indexOf('/');
      index >= 0;
      index = candidate.indexOf('/', index + 1)
    ) {
      if (
        index === 2 &&
        /^[a-z]:\//.test(candidate) &&
        normalizedRoots.has(candidate.slice(0, 3))
      ) {
        return true
      }
      if (index > 0 && normalizedRoots.has(candidate.slice(0, index))) {
        return true
      }
    }
    return false
  }
}

export function purgeDirCacheSubtrees(
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>,
  deletedPaths: ReadonlySet<string>,
  snapshot?: { cache: Record<string, DirCache>; keys: readonly string[] },
  keep?: (key: string) => boolean
): void {
  if (deletedPaths.size === 0) {
    return
  }
  const inSubtree = createSubtreeMatcher(deletedPaths)
  setDirCache((prev) => {
    let changed = false
    const next: Record<string, DirCache> = {}
    const keys = prev === snapshot?.cache ? snapshot.keys : Object.keys(prev)
    for (const key of keys) {
      if (inSubtree(key) && !keep?.(key)) {
        changed = true
      } else {
        next[key] = prev[key]
      }
    }
    return changed ? next : prev
  })
}

// Purge expanded descendants from Zustand after external deletion to prevent phantom folders.

export function purgeExpandedDirsSubtrees(
  worktreeId: string,
  deletedPaths: ReadonlySet<string>
): void {
  if (deletedPaths.size === 0) {
    return
  }
  const shouldPurge = createSubtreeMatcher(deletedPaths)
  useAppStore.setState((state) => {
    const current = state.expandedDirs[worktreeId]
    if (!current) {
      return state
    }

    const next = new Set<string>()
    let changed = false
    for (const dirPath of current) {
      if (shouldPurge(dirPath)) {
        changed = true
      } else {
        next.add(dirPath)
      }
    }

    if (!changed) {
      return state
    }

    return { expandedDirs: { ...state.expandedDirs, [worktreeId]: next } }
  })
}

// Drop deleted reveal targets so reveal cannot expand stale ancestors.

export function clearStalePendingReveal(worktreeId: string, deletedPath: string): void {
  useAppStore.setState((state) => {
    if (
      state.pendingExplorerReveal?.worktreeId === worktreeId &&
      isPathEqualOrDescendant(state.pendingExplorerReveal.filePath, deletedPath)
    ) {
      return { pendingExplorerReveal: null }
    }
    return state
  })
}

export type BatchPurgeRoots = {
  /** Queues a structural purge of `path` at batch position `index`. */
  purge: (path: string, index: number) => void
  /** Records a create or rename-to of `path` at batch position `index`. */
  recreate: (path: string, index: number) => void
  /** Purge roots, plus queued roots a later create of the same path superseded. */
  resolve: () => { roots: Set<string>; superseded: string[] }
}

/** Keeps batch order: a removal followed by a recreate of the same path must not purge the new listing. */
export function createBatchPurgeRoots(): BatchPurgeRoots {
  const queued: { path: string; index: number }[] = []
  const lastRecreateByPath = new Map<string, number>()
  return {
    purge: (path, index) => {
      queued.push({ path, index })
    },
    recreate: (path, index) => {
      lastRecreateByPath.set(normalizeRuntimePathForComparison(path), index)
    },
    resolve: () => {
      const roots = new Set<string>()
      const superseded: string[] = []
      for (const { path, index } of queued) {
        const recreatedAt = lastRecreateByPath.get(normalizeRuntimePathForComparison(path))
        if (recreatedAt !== undefined && recreatedAt > index) {
          superseded.push(path)
        } else {
          roots.add(path)
        }
      }
      return { roots, superseded: superseded.filter((path) => !roots.has(path)) }
    }
  }
}

/** Cleanup for events a cache that is not this workspace's cannot apply: store state and, when owned, selection. */
export function applyUnownedFileExplorerCleanup(
  worktreeId: string,
  worktreePath: string,
  events: readonly FsChangeEvent[],
  setSelectedPath?: Dispatch<SetStateAction<string | null>>
): void {
  const batch = createBatchPurgeRoots()
  events.forEach((event, index) => {
    if (event.kind === 'overflow') {
      return
    }
    const path = canonicalizeFileExplorerWatchPath(worktreePath, event.absolutePath)
    if (event.kind === 'delete') {
      if (path) {
        batch.purge(path, index)
      }
      return
    }
    if (event.kind === 'rename' && event.oldAbsolutePath) {
      const oldPath = canonicalizeFileExplorerWatchPath(worktreePath, event.oldAbsolutePath)
      if (oldPath) {
        batch.purge(oldPath, index)
      }
    }
    if (path && (event.kind === 'create' || event.kind === 'rename')) {
      batch.recreate(path, index)
    }
  })
  const { roots } = batch.resolve()
  if (roots.size === 0) {
    return
  }
  purgeExpandedDirsSubtrees(worktreeId, roots)
  for (const root of roots) {
    clearStalePendingReveal(worktreeId, root)
  }
  if (setSelectedPath) {
    const isRemoved = createSubtreeMatcher(roots)
    setSelectedPath((prev) => (prev && isRemoved(prev) ? null : prev))
  }
}
