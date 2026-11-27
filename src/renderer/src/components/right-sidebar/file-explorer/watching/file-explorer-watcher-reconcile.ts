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

export type BatchPathFate = 'untouched' | 'removed' | 'recreated'

export type BatchStructure = {
  /** A delete or rename-from: the path and its subtree are gone. */
  remove: (path: string) => void
  /** A create or rename-to: the path exists again, along with its ancestors. */
  create: (path: string) => void
  /** Removed paths, split by whether they are still gone when the batch ends. */
  resolve: () => { removedRoots: Set<string>; recreatedRoots: Set<string> }
  /**
   * The path's state when the batch ends, in call order, comparing paths as the platform does.
   * 'recreated' covers a path brought back after a removal, and the contents of a recreated dir.
   */
  fateOf: (path: string) => BatchPathFate
}

function isWithin(path: string, ancestor: string): boolean {
  return path === ancestor || path.startsWith(ancestor.endsWith('/') ? ancestor : `${ancestor}/`)
}

/** Batch order decides structure: a removal followed by a create of the same path is a new tree. */
export function createBatchStructure(): BatchStructure {
  const ops: { removal: boolean; path: string; key: string }[] = []
  const fateOfKey = (key: string): BatchPathFate => {
    const recreatedAncestors: string[] = []
    for (let index = ops.length - 1; index >= 0; index--) {
      const op = ops[index]
      if (op.removal) {
        if (isWithin(key, op.key)) {
          // Only an ancestor removed with this subtree and then recreated brings its contents back.
          return recreatedAncestors.some((ancestor) => isWithin(ancestor, op.key))
            ? 'recreated'
            : 'removed'
        }
      } else if (isWithin(op.key, key)) {
        const removedEarlier = ops
          .slice(0, index)
          .some((earlier) => earlier.removal && isWithin(key, earlier.key))
        return removedEarlier ? 'recreated' : 'untouched'
      } else if (isWithin(key, op.key)) {
        recreatedAncestors.push(op.key)
      }
    }
    return 'untouched'
  }
  return {
    remove: (path) => {
      ops.push({ removal: true, path, key: normalizeRuntimePathForComparison(path) })
    },
    create: (path) => {
      ops.push({ removal: false, path, key: normalizeRuntimePathForComparison(path) })
    },
    resolve: () => {
      const removedRoots = new Set<string>()
      const recreatedRoots = new Set<string>()
      const seen = new Set<string>()
      for (const { removal, path, key } of ops) {
        if (!removal || seen.has(key)) {
          continue
        }
        seen.add(key)
        if (fateOfKey(key) === 'removed') {
          removedRoots.add(path)
        } else {
          recreatedRoots.add(path)
        }
      }
      return { removedRoots, recreatedRoots }
    },
    fateOf: (path) =>
      ops.some((op) => op.removal)
        ? fateOfKey(normalizeRuntimePathForComparison(path))
        : 'untouched'
  }
}

/** Cleanup for events a cache that is not this workspace's cannot apply: store state and, when owned, selection. */
export function applyUnownedFileExplorerCleanup(
  worktreeId: string,
  worktreePath: string,
  events: readonly FsChangeEvent[],
  setSelectedPath?: Dispatch<SetStateAction<string | null>>
): void {
  const batch = createBatchStructure()
  for (const event of events) {
    if (event.kind === 'overflow') {
      continue
    }
    const path = canonicalizeFileExplorerWatchPath(worktreePath, event.absolutePath)
    if (event.kind === 'delete') {
      if (path) {
        batch.remove(path)
      }
      continue
    }
    if (event.kind === 'rename' && event.oldAbsolutePath) {
      const oldPath = canonicalizeFileExplorerWatchPath(worktreePath, event.oldAbsolutePath)
      if (oldPath) {
        batch.remove(oldPath)
      }
    }
    if (path && (event.kind === 'create' || event.kind === 'rename')) {
      batch.create(path)
    }
  }
  const { removedRoots: roots } = batch.resolve()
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
