import type { Dispatch, SetStateAction } from 'react'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { DirCache, TreeNode } from '../tree/file-explorer-types'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import {
  purgeDirCacheSubtrees,
  purgeExpandedDirsSubtrees,
  clearStalePendingReveal,
  createBatchPurgeRoots,
  createSubtreeMatcher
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
  followSymlinks?: boolean
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  setSelectedPath: Dispatch<SetStateAction<string | null>>
  refreshDir: (dirPath: string) => void
  refreshTree: () => void
  /** Supersedes reads under purged dirs, including first reads not yet in the `cache` snapshot; returns their dirs. */
  invalidateDirLoads?: (roots: ReadonlySet<string>) => readonly string[]
}

const cachedChildPathIndexes = new WeakMap<readonly TreeNode[], ReadonlyMap<string, TreeNode>>()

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
 * the render snapshot lists them yet.
 */
function recreatedTreeReads(
  recreatedPaths: readonly string[],
  args: ProcessFileExplorerFsPayloadArgs,
  cachePathIndex: () => ReadonlyMap<string, string>
): Set<string> {
  const { cache, currentWorktreePath, expanded, invalidateDirLoads } = args
  const recreated = new Set(recreatedPaths)
  // Keyed as the tree tracks them, so Windows casing drift in event paths cannot split a dir.
  const fencedByPath = new Map(
    (invalidateDirLoads?.(recreated) ?? []).map((key) => [
      normalizeRuntimePathForComparison(key),
      key
    ])
  )
  const reads = new Set<string>()
  for (const path of recreatedPaths) {
    const trackedDir =
      resolveCachedDirPath(cache, path, currentWorktreePath, cachePathIndex) ??
      fencedByPath.get(normalizeRuntimePathForComparison(path))
    if (trackedDir) {
      reads.add(trackedDir)
    }
  }
  const inRecreatedTree = createSubtreeMatcher(recreated)
  for (const dirPath of expanded) {
    if (inRecreatedTree(dirPath)) {
      reads.add(dirPath)
    }
  }
  return reads
}

export function processFileExplorerFsPayload(args: ProcessFileExplorerFsPayloadArgs): void {
  const {
    payload,
    currentWorktreePath,
    worktreeId,
    cache,
    setDirCache,
    setSelectedPath,
    refreshDir,
    refreshTree,
    invalidateDirLoads
  } = args
  if (
    normalizeRuntimePathForComparison(payload.worktreePath) !==
    normalizeRuntimePathForComparison(currentWorktreePath)
  ) {
    return
  }

  const dirsToRefresh = new Set<string>()
  let hasLinkedCache: boolean | undefined
  let cachedDirKeys: string[] | undefined
  let cachedDirPathIndex: ReadonlyMap<string, string> | undefined
  const cachePathIndex = (): ReadonlyMap<string, string> =>
    (cachedDirPathIndex ??= createCachedDirPathIndex(cache, (cachedDirKeys ??= Object.keys(cache))))
  const batch = createBatchPurgeRoots()
  const reconciledRenameSources = new Set<string>()
  const rootKey = normalizeRuntimePathForComparison(
    normalizeExplorerAbsolutePath(currentWorktreePath)
  )
  let needsFullRefresh = false

  for (const [index, evt] of payload.events.entries()) {
    const queueCachedDirPurge = (cachedDir: string | null): void => {
      if (cachedDir) {
        batch.purge(cachedDir, index)
      }
    }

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

      queueCachedDirPurge(cachedDir)
      // Files are never dirCache or expandedDirs keys, so purging a deleted file path is a no-op.
      batch.purge(normalizedPath, index)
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
      batch.recreate(normalizedPath, index)
      if (evt.kind === 'rename') {
        const oldPath = evt.oldAbsolutePath
          ? canonicalizeFileExplorerWatchPath(currentWorktreePath, evt.oldAbsolutePath)
          : null
        const cachedOldDir = oldPath
          ? resolveCachedDirPath(cache, oldPath, currentWorktreePath, cachePathIndex)
          : null
        if (oldPath) {
          batch.purge(oldPath, index)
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

        const cachedNewDir = resolveCachedDirPath(
          cache,
          normalizedPath,
          currentWorktreePath,
          cachePathIndex
        )
        queueCachedDirPurge(cachedOldDir)
        queueCachedDirPurge(cachedNewDir)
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

  const { roots: structuralPurgeRoots, superseded } = batch.resolve()
  const replacementReads = superseded.length
    ? recreatedTreeReads(superseded, args, cachePathIndex)
    : null
  if (structuralPurgeRoots.size > 0) {
    invalidateDirLoads?.(structuralPurgeRoots)
  }
  purgeDirCacheSubtrees(
    setDirCache,
    structuralPurgeRoots,
    cachedDirKeys ? { cache, keys: cachedDirKeys } : undefined
  )
  purgeExpandedDirsSubtrees(worktreeId, structuralPurgeRoots)
  if (replacementReads) {
    // Collapsed listings of the old tree go; the reread dirs keep theirs until replaced.
    const reread = new Set([...replacementReads].map(normalizeRuntimePathForComparison))
    purgeDirCacheSubtrees(setDirCache, new Set(superseded), undefined, (key) =>
      reread.has(normalizeRuntimePathForComparison(key))
    )
    for (const dirPath of replacementReads) {
      refreshDir(dirPath)
    }
  }

  if (needsFullRefresh) {
    refreshTree()
    return
  }

  const rootPath = normalizeExplorerAbsolutePath(currentWorktreePath)
  for (const dirPath of dirsToRefresh) {
    const isRoot =
      normalizeRuntimePathForComparison(dirPath) === normalizeRuntimePathForComparison(rootPath)
    if (isRoot || dirPath in cache) {
      refreshDir(dirPath)
    }
  }
}
