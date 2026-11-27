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
  deletedPaths: ReadonlySet<string>,
  keep?: (dirPath: string) => boolean
): void {
  if (deletedPaths.size === 0) {
    return
  }
  const inSubtree = createSubtreeMatcher(deletedPaths)
  const shouldPurge = (dirPath: string): boolean => inSubtree(dirPath) && !keep?.(dirPath)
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
  /** Removed paths, split by whether the batch ends with them gone or back. */
  resolve: () => { removedRoots: Set<string>; recreatedRoots: Set<string> }
  /**
   * The path's state when the batch ends, in call order, comparing paths as the platform does.
   * After a removal only what the batch creates again exists: a recreated folder's other contents
   * are 'removed', since the events do not show them.
   */
  fateOf: (path: string) => BatchPathFate
  /** True when a strict ancestor was removed and recreated in this batch (a replaced folder). */
  isInsideReplacedFolder: (path: string) => boolean
}

/** Parent of a normalized path, or null at a filesystem root ('/', 'c:/'). */
function parentPathKey(key: string): string | null {
  const slash = key.lastIndexOf('/')
  if (slash === -1 || key === '/' || (slash === 2 && key.length === 3 && key[1] === ':')) {
    return null
  }
  if (slash === 0) {
    return '/'
  }
  return slash === 2 && key[1] === ':' ? key.slice(0, 3) : key.slice(0, slash)
}

/**
 * Batch order decides structure. Work is O(events x path depth): each create marks its ancestors,
 * and each query walks its own ancestors, so 5,000 unrelated removals stay linear.
 */
export function createBatchStructure(): BatchStructure {
  let nextIndex = 0
  const removals: { path: string; key: string }[] = []
  const lastRemovalAt = new Map<string, number>()
  // Latest create at or below each path: a created descendant means its ancestors exist.
  const lastCreateWithin = new Map<string, number>()
  type Resolution = {
    removedRoots: Set<string>
    recreatedRoots: Set<string>
    recreatedKeys: Set<string>
  }
  let resolution: Resolution | null = null

  const latestRemovalCovering = (key: string): number => {
    let latest = -1
    for (let current: string | null = key; current !== null; current = parentPathKey(current)) {
      latest = Math.max(latest, lastRemovalAt.get(current) ?? -1)
    }
    return latest
  }
  const fateOfKey = (key: string): BatchPathFate => {
    const removedAt = latestRemovalCovering(key)
    if (removedAt === -1) {
      return 'untouched'
    }
    return (lastCreateWithin.get(key) ?? -1) > removedAt ? 'recreated' : 'removed'
  }
  const resolve = (): Resolution => {
    if (resolution) {
      return resolution
    }
    const removedRoots = new Set<string>()
    const recreatedRoots = new Set<string>()
    const recreatedKeys = new Set<string>()
    const seen = new Set<string>()
    for (const { path, key } of removals) {
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      if (fateOfKey(key) === 'removed') {
        removedRoots.add(path)
      } else {
        recreatedRoots.add(path)
        recreatedKeys.add(key)
      }
    }
    resolution = { removedRoots, recreatedRoots, recreatedKeys }
    return resolution
  }

  return {
    remove: (path) => {
      const key = normalizeRuntimePathForComparison(path)
      lastRemovalAt.set(key, nextIndex++)
      removals.push({ path, key })
      resolution = null
    },
    create: (path) => {
      const at = nextIndex++
      for (
        let current: string | null = normalizeRuntimePathForComparison(path);
        current !== null;
        current = parentPathKey(current)
      ) {
        lastCreateWithin.set(current, at)
      }
      resolution = null
    },
    resolve: () => {
      const { removedRoots, recreatedRoots } = resolve()
      return { removedRoots, recreatedRoots }
    },
    fateOf: (path) =>
      removals.length === 0 ? 'untouched' : fateOfKey(normalizeRuntimePathForComparison(path)),
    isInsideReplacedFolder: (path) => {
      if (removals.length === 0) {
        return false
      }
      const replaced = resolve().recreatedKeys
      for (
        let current = parentPathKey(normalizeRuntimePathForComparison(path));
        current !== null;
        current = parentPathKey(current)
      ) {
        if (replaced.has(current)) {
          return true
        }
      }
      return false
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
  const { removedRoots: roots, recreatedRoots } = batch.resolve()
  // A replaced folder keeps only what the batch recreated.
  purgeExpandedDirsSubtrees(
    worktreeId,
    recreatedRoots,
    (dirPath) => batch.fateOf(dirPath) === 'recreated'
  )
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
