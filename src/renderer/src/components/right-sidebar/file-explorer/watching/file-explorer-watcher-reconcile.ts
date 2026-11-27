import type { Dispatch, SetStateAction } from 'react'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { DirCache } from '../tree/file-explorer-types'
import { isPathEqualOrDescendant } from '../navigation/file-explorer-paths'
import { useAppStore } from '@/store/index'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { canonicalizeFileExplorerWatchPath } from './file-explorer-watch-path'
import { forEachPathPrefix, parentPathKey } from './file-explorer-path-prefixes'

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

export function purgeDirCacheEntries(
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>,
  shouldPurge: (dirPath: string) => boolean,
  snapshot: { cache: Record<string, DirCache>; keys: readonly string[] }
): Set<string> {
  const purged = new Set(snapshot.keys.filter(shouldPurge))
  setDirCache((prev) => {
    if (prev === snapshot.cache && purged.size === 0) {
      return prev
    }
    let changed = false
    const next: Record<string, DirCache> = {}
    const fromSnapshot = prev === snapshot.cache
    const keys = fromSnapshot ? snapshot.keys : Object.keys(prev)
    for (const key of keys) {
      if (fromSnapshot ? purged.has(key) : shouldPurge(key)) {
        changed = true
      } else {
        next[key] = prev[key]
      }
    }
    return changed ? next : prev
  })
  return purged
}

// Purge expanded descendants from Zustand after external deletion to prevent phantom folders.

export function purgeExpandedDirs(
  worktreeId: string,
  shouldPurge: (dirPath: string) => boolean,
  snapshot?: ReadonlySet<string>
): Set<string> {
  const purged = new Set(snapshot ? [...snapshot].filter(shouldPurge) : [])
  useAppStore.setState((state) => {
    const current = state.expandedDirs[worktreeId]
    if (!current || (current === snapshot && purged.size === 0)) {
      return state
    }

    const next = new Set<string>()
    let changed = false
    for (const dirPath of current) {
      if (current === snapshot ? purged.has(dirPath) : shouldPurge(dirPath)) {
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
  return purged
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
  /** Previously purged paths a creation at or above them makes eligible for a fresh read. */
  recreatedPathsAmong: (candidates: ReadonlySet<string>) => string[]
  /** True when a strict ancestor was removed and recreated in this batch (a replaced folder). */
  isInsideReplacedFolder: (path: string) => boolean
}

/**
 * Batch order decides structure. Work is O(events x path depth): each create marks its ancestors,
 * and each query walks its own ancestors, so 5,000 unrelated removals stay linear.
 */
export function createBatchStructure(): BatchStructure {
  let nextIndex = 0
  // All per-path state lives in maps keyed by comparison key; the first removed spelling is kept.
  const removedPathByKey = new Map<string, string>()
  const lastRemovalAt = new Map<string, number>()
  // Latest create at or below each path: a created descendant means its ancestors exist.
  const lastCreateWithin = new Map<string, number>()
  const createdKeys = new Set<string>()
  type Resolution = {
    removedRoots: Set<string>
    recreatedRoots: Set<string>
    recreatedKeys: Set<string>
  }
  let resolution: Resolution | null = null

  const latestRemovalCovering = (key: string): number => {
    let latest = -1
    forEachPathPrefix(key, (prefix) => {
      latest = Math.max(latest, lastRemovalAt.get(prefix) ?? -1)
    })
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
    for (const [key, path] of removedPathByKey) {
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
      if (!removedPathByKey.has(key)) {
        removedPathByKey.set(key, path)
      }
      resolution = null
    },
    create: (path) => {
      const at = nextIndex++
      const key = normalizeRuntimePathForComparison(path)
      createdKeys.add(key)
      forEachPathPrefix(key, (prefix) => {
        lastCreateWithin.set(prefix, at)
      })
      resolution = null
    },
    resolve: () => {
      const { removedRoots, recreatedRoots } = resolve()
      return { removedRoots, recreatedRoots }
    },
    fateOf: (path) =>
      removedPathByKey.size === 0
        ? 'untouched'
        : fateOfKey(normalizeRuntimePathForComparison(path)),
    recreatedPathsAmong: (candidates) => {
      const recreated: string[] = []
      if (createdKeys.size === 0) {
        return recreated
      }
      for (const path of candidates) {
        const key = normalizeRuntimePathForComparison(path)
        let covered = false
        forEachPathPrefix(key, (prefix) => {
          covered = createdKeys.has(prefix)
          return covered
        })
        if (covered && fateOfKey(key) !== 'removed') {
          recreated.push(path)
        }
      }
      return recreated
    },
    isInsideReplacedFolder: (path) => {
      if (removedPathByKey.size === 0) {
        return false
      }
      const replaced = resolve().recreatedKeys
      let inside = false
      forEachPathPrefix(parentPathKey(normalizeRuntimePathForComparison(path)), (prefix) => {
        inside = replaced.has(prefix)
        return inside
      })
      return inside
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
  const isRemoved = createSubtreeMatcher(roots)
  if (roots.size || recreatedRoots.size) {
    const inRecreatedTree = createSubtreeMatcher(recreatedRoots)
    purgeExpandedDirs(
      worktreeId,
      (dirPath) =>
        isRemoved(dirPath) || (inRecreatedTree(dirPath) && batch.fateOf(dirPath) !== 'recreated')
    )
  }
  if (roots.size === 0) {
    return
  }
  for (const root of roots) {
    clearStalePendingReveal(worktreeId, root)
  }
  if (setSelectedPath) {
    setSelectedPath((prev) => (prev && isRemoved(prev) ? null : prev))
  }
}
