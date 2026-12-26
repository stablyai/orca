import type { Dispatch, SetStateAction } from 'react'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import { useAppStore } from '@/store/index'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { canonicalizeFileExplorerWatchPath } from '@/lib/files/explorer/file-explorer-watch-path'
import { forEachPathPrefix, parentPathKey } from './file-explorer-path-prefixes'

// dirCache is component-local; accept its setter without coupling the watch effect to Zustand.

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

export type BatchPathFate = 'untouched' | 'removed' | 'recreated'

export type BatchStructure = {
  /** A delete or rename-from: the path and its subtree are gone. */
  remove: (path: string) => void
  /** Records a rename so selections can follow the entry that remains. */
  rename: (fromPath: string, toPath: string, isDirectory?: boolean) => void
  /** Returns the surviving path for a renamed entry, or null when it is gone. */
  renamedPath: (path: string) => string | null
  /**
   * A create or rename-to: the path exists again, along with its ancestors. With `isDirectory`
   * false a file now holds the path, so a folder removed there stays removed.
   */
  create: (path: string, isDirectory?: boolean) => void
  /** Removed paths, split by whether the batch ends with them gone or back. */
  resolve: () => { removedRoots: Set<string>; recreatedRoots: Set<string> }
  /**
   * The path's state when the batch ends, in call order, comparing paths as the platform does.
   * After a removal only what the batch creates again exists: a recreated folder's other contents
   * are 'removed', since the events do not show them.
   */
  fateOf: (path: string) => BatchPathFate
  /** Like `fateOf`, but a file created at the path also brings it back; for files a user may target. */
  entryFateOf: (path: string) => BatchPathFate
  /** Whether a creation at, above or below this path makes it eligible for a fresh read. */
  creationTouches: (path: string) => boolean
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
  const lastFileCreateAt = new Map<string, number>()
  const renamedPathByKey = new Map<string, { fromPath: string; toPath: string }>()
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
  const entryFateOfPath = (path: string): BatchPathFate => {
    if (removedPathByKey.size === 0) {
      return 'untouched'
    }
    const key = normalizeRuntimePathForComparison(path)
    const fate = fateOfKey(key)
    return fate === 'removed' && (lastFileCreateAt.get(key) ?? -1) > latestRemovalCovering(key)
      ? 'recreated'
      : fate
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
  const remove = (path: string): void => {
    const key = normalizeRuntimePathForComparison(path)
    lastRemovalAt.set(key, nextIndex++)
    if (!removedPathByKey.has(key)) {
      removedPathByKey.set(key, path)
    }
    resolution = null
  }
  const create = (path: string, isDirectory?: boolean): void => {
    const at = nextIndex++
    const key = normalizeRuntimePathForComparison(path)
    const isFile = isDirectory === false
    if (isFile) {
      lastFileCreateAt.set(key, at)
    } else {
      createdKeys.add(key)
    }
    // A file proves its ancestors exist, but no folder at its own path.
    forEachPathPrefix(isFile ? parentPathKey(key) : key, (prefix) => {
      lastCreateWithin.set(prefix, at)
    })
    resolution = null
  }

  return {
    remove,
    rename: (fromPath, toPath, isDirectory) => {
      remove(fromPath)
      create(toPath, isDirectory)
      renamedPathByKey.set(normalizeRuntimePathForComparison(fromPath), { fromPath, toPath })
    },
    renamedPath: (path) => {
      if (entryFateOfPath(path) !== 'removed') {
        return null
      }
      let current = path
      const visited = new Set<string>()
      for (;;) {
        const currentKey = normalizeRuntimePathForComparison(current)
        if (visited.has(currentKey)) {
          return null
        }
        visited.add(currentKey)
        const match = [...renamedPathByKey.entries()]
          .filter(([fromKey]) => currentKey === fromKey || currentKey.startsWith(`${fromKey}/`))
          .sort(([left], [right]) => right.length - left.length)[0]
        if (!match) {
          return null
        }
        const [fromKey, { fromPath, toPath }] = match
        const suffix = currentKey.slice(fromKey.length)
        current = `${toPath}${suffix}`
        if (entryFateOfPath(current) !== 'removed') {
          return current
        }
        if (fromPath === current) {
          return null
        }
      }
    },
    create,
    resolve: () => {
      const { removedRoots, recreatedRoots } = resolve()
      return { removedRoots, recreatedRoots }
    },
    fateOf: (path) =>
      removedPathByKey.size === 0
        ? 'untouched'
        : fateOfKey(normalizeRuntimePathForComparison(path)),
    entryFateOf: entryFateOfPath,
    creationTouches: (path) => {
      if (lastCreateWithin.size === 0 && createdKeys.size === 0) {
        return false
      }
      const key = normalizeRuntimePathForComparison(path)
      if (lastCreateWithin.has(key)) {
        return true
      }
      let covered = false
      forEachPathPrefix(key, (prefix) => {
        covered = createdKeys.has(prefix)
        return covered
      })
      return covered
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
        if (path) {
          batch.rename(oldPath, path, event.isDirectory)
        } else {
          batch.remove(oldPath)
        }
      }
    }
    if (path && event.kind === 'create') {
      batch.create(path, event.isDirectory)
    }
  }
  const { removedRoots: roots, recreatedRoots } = batch.resolve()
  if (roots.size === 0 && recreatedRoots.size === 0) {
    return
  }
  // A replaced folder keeps only what the batch recreated; expansion, reveal and selection agree.
  purgeExpandedDirs(worktreeId, (path) => batch.fateOf(path) === 'removed')
  clearRemovedFileExplorerTargets(worktreeId, batch, setSelectedPath)
}

export function clearRemovedFileExplorerTargets(
  worktreeId: string,
  batch: BatchStructure,
  setSelectedPath?: Dispatch<SetStateAction<string | null>>
): void {
  // A reveal or selection may name a file the batch created again.
  const isGone = (path: string): boolean => batch.entryFateOf(path) === 'removed'
  useAppStore.setState((state) =>
    state.pendingExplorerReveal?.worktreeId === worktreeId &&
    isGone(state.pendingExplorerReveal.filePath)
      ? { pendingExplorerReveal: null }
      : state
  )
  if (setSelectedPath) {
    setSelectedPath((prev) => {
      if (!prev || !isGone(prev)) {
        return prev
      }
      return batch.renamedPath(prev)
    })
  }
}
