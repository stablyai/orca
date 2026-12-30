import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import type { ProcessFileExplorerFsPayloadArgs } from './file-explorer-watch-reconcile'
import {
  clearRemovedFileExplorerTargets,
  purgeDirCacheEntries,
  purgeExpandedDirs,
  createSubtreeMatcher,
  type BatchPathFate,
  type BatchStructure
} from './file-explorer-watcher-reconcile'
import { resolveCachedDirPath } from '@/lib/files/explorer/file-explorer-watch-path'

const EMPTY_PURGED_KEYS: ReadonlySet<string> = new Set()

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
  const { cache, currentWorktreePath, expanded, displayRootPath, invalidateDirLoads } = args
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
  if (displayRootPath && inRecreatedTree(displayRootPath)) {
    candidates.push(displayRootPath)
  }
  // A replaced folder's collapsed children are never read; only what the batch recreated survives.
  return new Set(
    candidates.filter(
      (dirPath) =>
        batch.fateOf(dirPath) === 'recreated' &&
        (expanded.has(dirPath) ||
          dirPath === displayRootPath ||
          !batch.isInsideReplacedFolder(dirPath))
    )
  )
}

/** Removed snapshot keys and the independent fate of the derived display root. */
export type FileExplorerBatchPurge = {
  purgedCacheKeys: ReadonlySet<string>
  purgedStoredExpandedKeys: ReadonlySet<string>
  displayRootFate: BatchPathFate
}

export function reconcileFileExplorerWatchSubtrees(
  args: ProcessFileExplorerFsPayloadArgs,
  batch: BatchStructure,
  cachePathIndex: () => ReadonlyMap<string, string>,
  cacheKeys: () => readonly string[]
): FileExplorerBatchPurge | null {
  const {
    cache,
    expanded,
    worktreeId,
    displayRootPath,
    setDirCache,
    setSelectedPath,
    refreshDir,
    invalidateDirLoads,
    cancelDirRefreshes
  } = args
  const { removedRoots, recreatedRoots } = batch.resolve()
  // Reads queued for an old tree must not start once it is gone; this batch's own reads come after.
  cancelDirRefreshes?.(new Set([...removedRoots, ...recreatedRoots]))
  const rereadKeys = recreatedRoots.size
    ? recreatedTreeReads(recreatedRoots, batch, args, cachePathIndex)
    : new Set<string>()
  if (removedRoots.size > 0) {
    invalidateDirLoads?.(removedRoots)
  }
  let displayRootFate = displayRootPath ? batch.fateOf(displayRootPath) : 'untouched'
  if (
    displayRootFate === 'untouched' &&
    displayRootPath &&
    batch.creationTouches(displayRootPath)
  ) {
    displayRootFate = 'recreated'
  }
  let purgedCacheKeys = EMPTY_PURGED_KEYS
  let purgedStoredExpandedKeys = EMPTY_PURGED_KEYS
  if (removedRoots.size || recreatedRoots.size) {
    clearRemovedFileExplorerTargets(worktreeId, batch, setSelectedPath)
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
      { cache, keys: cacheKeys() }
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
  return purgedCacheKeys.size || purgedStoredExpandedKeys.size || displayRootFate !== 'untouched'
    ? { purgedCacheKeys, purgedStoredExpandedKeys, displayRootFate }
    : null
}
