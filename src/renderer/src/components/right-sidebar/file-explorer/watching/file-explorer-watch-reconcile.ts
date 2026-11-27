import type { Dispatch, SetStateAction } from 'react'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { DirCache, TreeNode } from '../tree/file-explorer-types'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import {
  purgeDirCacheEntries,
  purgeExpandedDirs,
  clearStalePendingReveal,
  createBatchStructure,
  createSubtreeMatcher,
  type BatchPathFate,
  type BatchStructure
} from './file-explorer-watcher-reconcile'
import {
  canonicalizeFileExplorerWatchPath,
  createCachedDirPathIndex,
  normalizeExplorerAbsolutePath,
  parentDirForWatchPath,
  resolveCachedDirPath
} from './file-explorer-watch-path'

export type ProcessFileExplorerFsPayloadArgs = {
  payload: FsChangedPayload
  currentWorktreePath: string
  worktreeId: string
  cache: Record<string, DirCache>
  expanded: Set<string>
  derivedDisplayRoot?: string | null
  followSymlinks?: boolean
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  setSelectedPath: Dispatch<SetStateAction<string | null>>
  refreshDir: (dirPath: string) => void
  refreshTree: () => void
  /** Supersedes reads under purged dirs, including first reads not yet in the `cache` snapshot; returns their dirs. */
  invalidateDirLoads?: (roots: ReadonlySet<string>) => readonly string[]
  /** Drops reads queued for these subtrees before they take a load token. */
  cancelDirRefreshes?: (roots: ReadonlySet<string>) => void
  /** Whether a dir has a read outstanding, so a dir whose row has not rendered still counts as listed. */
  isDirLoadOutstanding?: (dirPath: string) => boolean
}

const cachedChildPathIndexes = new WeakMap<readonly TreeNode[], ReadonlyMap<string, TreeNode>>()
const EMPTY_PURGED_KEYS: ReadonlySet<string> = new Set()

function cachedDirectoryChild(
  cache: Record<string, DirCache>,
  cachedDirPath: string,
  childPath: string
): TreeNode | undefined {
  const children = cache[cachedDirPath]?.children
  if (!children) {
    return undefined
  }
  let childPaths = cachedChildPathIndexes.get(children)
  if (!childPaths) {
    childPaths = new Map(
      children.map((child) => [normalizeRuntimePathForComparison(child.path), child])
    )
    cachedChildPathIndexes.set(children, childPaths)
  }
  return childPaths.get(normalizeRuntimePathForComparison(childPath))
}

function hasCachedDirectoryLink(
  cache: Record<string, DirCache>,
  pathIndex: ReadonlyMap<string, string>
): boolean {
  for (const dirPath of pathIndex.values()) {
    for (const child of cache[dirPath].children) {
      if (child.isSymlink && pathIndex.has(normalizeRuntimePathForComparison(child.path))) {
        return true
      }
    }
  }
  return false
}

/**
 * A dir deleted and recreated in one batch is a new tree. Every read of the old tree is fenced,
 * and the dir (when cached or being read) and its expanded descendants are reread, whether or not
 * the render snapshot lists them yet, unless the batch ends with them removed.
 */
function recreatedTreeReads(
  recreatedRoots: ReadonlySet<string>,
  batch: BatchStructure,
  args: ProcessFileExplorerFsPayloadArgs,
  cachePathIndex: () => ReadonlyMap<string, string>
): Set<string> {
  const { cache, currentWorktreePath, expanded, derivedDisplayRoot, invalidateDirLoads } = args
  // Keyed as the tree tracks them, so Windows casing drift in event paths cannot split a dir.
  const fencedByPath = new Map(
    (invalidateDirLoads?.(recreatedRoots) ?? []).map((key) => [
      normalizeRuntimePathForComparison(key),
      key
    ])
  )
  const candidates: string[] = []
  for (const path of recreatedRoots) {
    const trackedDir =
      resolveCachedDirPath(cache, path, currentWorktreePath, cachePathIndex) ??
      fencedByPath.get(normalizeRuntimePathForComparison(path))
    if (trackedDir) {
      candidates.push(trackedDir)
    }
  }
  const inRecreatedTree = createSubtreeMatcher(recreatedRoots)
  for (const dirPath of expanded) {
    if (inRecreatedTree(dirPath)) {
      candidates.push(dirPath)
    }
  }
  if (derivedDisplayRoot && inRecreatedTree(derivedDisplayRoot)) {
    candidates.push(derivedDisplayRoot)
  }
  // A replaced folder's collapsed children are never read; only what the batch recreated survives.
  return new Set(
    candidates.filter(
      (dirPath) =>
        batch.fateOf(dirPath) === 'recreated' &&
        (expanded.has(dirPath) ||
          dirPath === derivedDisplayRoot ||
          !batch.isInsideReplacedFolder(dirPath))
    )
  )
}

/** Removed snapshot keys and the independent fate of the derived display root. */
export type FileExplorerBatchPurge = {
  purgedCacheKeys: ReadonlySet<string>
  purgedStoredExpandedKeys: ReadonlySet<string>
  derivedRootFate: BatchPathFate
}

/** Applies a watch batch; returns what it purged so callers can hide it from a stale snapshot. */
export function processFileExplorerFsPayload(
  args: ProcessFileExplorerFsPayloadArgs
): FileExplorerBatchPurge | null {
  const {
    payload,
    currentWorktreePath,
    worktreeId,
    cache,
    expanded,
    derivedDisplayRoot,
    setDirCache,
    setSelectedPath,
    refreshDir,
    refreshTree,
    invalidateDirLoads,
    cancelDirRefreshes,
    isDirLoadOutstanding
  } = args
  if (
    normalizeRuntimePathForComparison(payload.worktreePath) !==
    normalizeRuntimePathForComparison(currentWorktreePath)
  ) {
    return null
  }

  const dirsToRefresh = new Set<string>()
  let hasLinkedCache: boolean | undefined
  let cachedDirKeys: string[] | undefined
  let cachedDirPathIndex: ReadonlyMap<string, string> | undefined
  const cachePathIndex = (): ReadonlyMap<string, string> =>
    (cachedDirPathIndex ??= createCachedDirPathIndex(cache, (cachedDirKeys ??= Object.keys(cache))))
  const batch = createBatchStructure()
  const reconciledRenameSources = new Set<string>()
  const rootKey = normalizeRuntimePathForComparison(
    normalizeExplorerAbsolutePath(currentWorktreePath)
  )
  let needsFullRefresh = false

  for (const evt of payload.events) {
    if (evt.kind === 'overflow') {
      needsFullRefresh = true
      break
    }

    const normalizedPath = canonicalizeFileExplorerWatchPath(currentWorktreePath, evt.absolutePath)
    if (!normalizedPath) {
      continue
    }

    const parent = parentDirForWatchPath(normalizedPath)
    const cachedParent = resolveCachedDirPath(cache, parent, currentWorktreePath, cachePathIndex)
    const updatedChild =
      evt.kind === 'update' && cachedParent
        ? cachedDirectoryChild(cache, cachedParent, normalizedPath)
        : undefined
    const knownFileUpdate =
      evt.kind === 'update' &&
      evt.isDirectory !== true &&
      updatedChild !== undefined &&
      !updatedChild.isDirectory &&
      updatedChild.isSymlink === false
    if (!knownFileUpdate) {
      hasLinkedCache ??= hasCachedDirectoryLink(cache, cachePathIndex())
      // Native events name the target, so cached aliases need the existing bounded refresh too.
      needsFullRefresh ||= hasLinkedCache
    }

    if (evt.kind === 'delete') {
      // Deleted events lack isDirectory; cached keys identify tracked directories (design §4.4).
      const cachedDir = resolveCachedDirPath(
        cache,
        normalizedPath,
        currentWorktreePath,
        cachePathIndex
      )
      const wasDirectory = cachedDir !== null

      // Files are never dirCache or expandedDirs keys, so purging a deleted file path is a no-op.
      batch.remove(normalizedPath)
      if (normalizeRuntimePathForComparison(normalizedPath) === rootKey) {
        // The root's own read relists it or reports it missing.
        dirsToRefresh.add(currentWorktreePath)
      }

      clearStalePendingReveal(worktreeId, normalizedPath)

      setSelectedPath((prev) => {
        if (
          prev &&
          normalizeRuntimePathForComparison(prev) ===
            normalizeRuntimePathForComparison(normalizedPath)
        ) {
          return null
        }
        if (prev && wasDirectory && isPathInsideOrEqual(normalizedPath, prev)) {
          return null
        }
        return prev
      })

      if (cachedParent) {
        dirsToRefresh.add(cachedParent)
      }
    } else if (evt.kind === 'create' || evt.kind === 'rename') {
      // Refresh create/rename parents immediately (#10264); case-insensitive lookup covers Windows watcher casing drift.
      if (cachedParent) {
        dirsToRefresh.add(cachedParent)
      }
      if (evt.kind === 'create') {
        batch.create(normalizedPath)
      } else {
        const oldPath = evt.oldAbsolutePath
          ? canonicalizeFileExplorerWatchPath(currentWorktreePath, evt.oldAbsolutePath)
          : null
        const cachedOldDir = oldPath
          ? resolveCachedDirPath(cache, oldPath, currentWorktreePath, cachePathIndex)
          : null
        if (oldPath) {
          batch.remove(oldPath)
          const oldParent = parentDirForWatchPath(oldPath)
          const cachedOldParent = resolveCachedDirPath(
            cache,
            oldParent,
            currentWorktreePath,
            cachePathIndex
          )
          if (cachedOldParent) {
            dirsToRefresh.add(cachedOldParent)
          }

          const sourceKey = normalizeRuntimePathForComparison(oldPath)
          if (!reconciledRenameSources.has(sourceKey)) {
            reconciledRenameSources.add(sourceKey)
            clearStalePendingReveal(worktreeId, oldPath)
            setSelectedPath((prev) => {
              if (!prev) {
                return prev
              }
              const selectedSource = normalizeRuntimePathForComparison(prev)
              if (selectedSource === sourceKey) {
                return null
              }
              return cachedOldDir && isPathInsideOrEqual(oldPath, prev) ? null : prev
            })
          }
        }

        // A rename onto a listed dir, or one still being read, replaces that tree.
        if (
          resolveCachedDirPath(cache, normalizedPath, currentWorktreePath, cachePathIndex) ||
          isDirLoadOutstanding?.(normalizedPath)
        ) {
          batch.remove(normalizedPath)
        }
        batch.create(normalizedPath)
      }
    } else if (evt.kind === 'update') {
      const cachedDir = resolveCachedDirPath(
        cache,
        normalizedPath,
        currentWorktreePath,
        cachePathIndex
      )
      if (evt.isDirectory === true && cachedDir) {
        dirsToRefresh.add(cachedDir)
        continue
      }

      // Windows can classify a new file as update; existing file updates do not invalidate the tree.
      if (
        cachedParent &&
        !dirsToRefresh.has(cachedParent) &&
        !cachedDirectoryChild(cache, cachedParent, normalizedPath)
      ) {
        dirsToRefresh.add(cachedParent)
      }
    }
  }

  const { removedRoots, recreatedRoots } = batch.resolve()
  // Reads queued for an old tree must not start once it is gone; this batch's own reads come after.
  cancelDirRefreshes?.(new Set([...removedRoots, ...recreatedRoots]))
  const rereadKeys = recreatedRoots.size
    ? recreatedTreeReads(recreatedRoots, batch, args, cachePathIndex)
    : new Set<string>()
  if (removedRoots.size > 0) {
    invalidateDirLoads?.(removedRoots)
  }
  let derivedRootFate = derivedDisplayRoot ? batch.fateOf(derivedDisplayRoot) : 'untouched'
  if (
    derivedRootFate === 'untouched' &&
    derivedDisplayRoot &&
    batch.creationCovers(derivedDisplayRoot)
  ) {
    derivedRootFate = 'recreated'
  }
  let purgedCacheKeys = EMPTY_PURGED_KEYS
  let purgedStoredExpandedKeys = EMPTY_PURGED_KEYS
  if (removedRoots.size || recreatedRoots.size) {
    const inRemovedTree = removedRoots.size > 0 ? createSubtreeMatcher(removedRoots) : null
    const inReplacedTree = recreatedRoots.size > 0 ? createSubtreeMatcher(recreatedRoots) : null
    const reread = new Set([...rereadKeys].map(normalizeRuntimePathForComparison))
    purgedCacheKeys = purgeDirCacheEntries(
      setDirCache,
      (key) =>
        Boolean(
          inRemovedTree?.(key) ||
          (inReplacedTree?.(key) && !reread.has(normalizeRuntimePathForComparison(key)))
        ),
      { cache, keys: cachedDirKeys ?? Object.keys(cache) }
    )
    // A replaced folder keeps only the expansions of what the batch recreated.
    purgedStoredExpandedKeys = purgeExpandedDirs(
      worktreeId,
      (key) =>
        Boolean(
          inRemovedTree?.(key) || (inReplacedTree?.(key) && batch.fateOf(key) !== 'recreated')
        ),
      expanded
    )
    for (const dirPath of rereadKeys) {
      refreshDir(dirPath)
    }
  }
  const purged: FileExplorerBatchPurge | null =
    purgedCacheKeys.size || purgedStoredExpandedKeys.size || derivedRootFate !== 'untouched'
      ? { purgedCacheKeys, purgedStoredExpandedKeys, derivedRootFate }
      : null

  if (needsFullRefresh) {
    refreshTree()
    return purged
  }

  const rootPath = normalizeExplorerAbsolutePath(currentWorktreePath)
  for (const dirPath of dirsToRefresh) {
    const isRoot =
      normalizeRuntimePathForComparison(dirPath) === normalizeRuntimePathForComparison(rootPath)
    // The root's own read reports it missing; a dir the batch ends without, or a collapsed child
    // of a replaced folder, is not read.
    if (
      isRoot ||
      (dirPath in cache &&
        batch.fateOf(dirPath) !== 'removed' &&
        (expanded.has(dirPath) ||
          dirPath === derivedDisplayRoot ||
          !batch.isInsideReplacedFolder(dirPath)))
    ) {
      refreshDir(dirPath)
    }
  }
  return purged
}
