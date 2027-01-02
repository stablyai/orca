import type { Dispatch, SetStateAction } from 'react'
import type { FsChangedPayload, FsChangeEvent } from '#shared/file-watch/filesystem-change-event'
import type {
  DirCache,
  TreeNode,
  UseFileExplorerTreeResult
} from '@/lib/files/explorer/file-explorer-types'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  createBatchStructure,
  createSubtreeMatcher,
  type BatchStructure
} from './file-explorer-watcher-reconcile'
import { forEachPathPrefix, parentPathKey } from './file-explorer-path-prefixes'
import { isExplorerDirectoryVisible } from '../navigation/file-explorer-display-root'
import { isCoveredByRecursiveWatch } from '@/lib/editor/external-changes/watching/editor-external-watch-symlink-coverage'
import {
  canonicalizeFileExplorerWatchPath,
  createCachedDirPathIndex,
  normalizeExplorerAbsolutePath,
  parentDirForWatchPath,
  resolveCachedDirPath
} from '@/lib/files/explorer/file-explorer-watch-path'

import {
  reconcileFileExplorerWatchSubtrees,
  type FileExplorerBatchPurge
} from './file-explorer-watch-subtree-purge'

export type ProcessFileExplorerFsPayloadArgs = {
  payload: FsChangedPayload
  /** The local link watch already names this alias. The worktree watch covers real paths. */
  fromLinkedFolder?: boolean
  currentWorktreePath: string
  worktreeId: string
  cache: Record<string, DirCache>
  expanded: Set<string>
  displayRootPath?: string | null
  followSymlinks?: boolean
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  setSelectedPath: Dispatch<SetStateAction<string | null>>
  /** `grouped` folders share cache commits, so many open folders under a link do not each render. */
  refreshDir: (dirPath: string, grouped?: boolean) => void
  refreshTree: () => void
  markDirsStale: (paths: string[]) => void
  invalidateDirLoads?: UseFileExplorerTreeResult['invalidateDirLoads']
  /** Drops reads queued for these subtrees before they take a load token. */
  cancelDirRefreshes?: (roots: ReadonlySet<string>) => void
  /** Whether a dir has a read outstanding, so a dir whose row has not rendered still counts as listed. */
  isDirLoadOutstanding?: (dirPath: string) => boolean
  isDirStale?: UseFileExplorerTreeResult['isDirStale']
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

const listingLinks = new WeakMap<readonly TreeNode[], TreeNode[]>()
const invalidatedTargets = new WeakSet<NonNullable<TreeNode['symlinkTarget']>>()

function cachedLinks(children: readonly TreeNode[]): TreeNode[] {
  let links = listingLinks.get(children)
  if (!links) {
    links = children.filter((child) => child.isSymlink)
    listingLinks.set(children, links)
  }
  return links
}

/** A sibling name is useful only if current listings reach it without traversing another link. */
function isPlainDirectory(
  path: string,
  rootKey: string,
  { cache, isDirStale }: ProcessFileExplorerFsPayloadArgs,
  index: ReadonlyMap<string, string>
): boolean {
  while (normalizeRuntimePathForComparison(path) !== rootKey) {
    const parent = index.get(normalizeRuntimePathForComparison(parentDirForWatchPath(path)))
    if (!parent || parent === path || isDirStale?.(parent)) {
      return false
    }
    const row = cachedDirectoryChild(cache, parent, path)
    if (!row?.isDirectory || row.isSymlink !== false) {
      return false
    }
    path = parent
  }
  return true
}

/** The link's parent shows a row whose target or type may be wrong now. Returns true when only a
 *  full refresh can replace the read that is running. */
function rereadChangedLink(
  args: ProcessFileExplorerFsPayloadArgs,
  parent: string,
  target: TreeNode['symlinkTarget'],
  rootKey: string,
  rereadByFullRefresh: boolean
): boolean {
  const { isDirLoadOutstanding } = args
  // Invalidate before the first expansion too: a second event may beat the parent read.
  if (target) {
    invalidatedTargets.add(target)
  }
  // A pre-retarget listing could otherwise publish a fresh row with the old hint.
  if (rereadByFullRefresh || !isDirLoadOutstanding?.(parent)) {
    return false
  }
  if (normalizeRuntimePathForComparison(parent) === rootKey) {
    // Superseding the root read would abort a running full refresh before its open folders.
    return true
  }
  args.invalidateDirLoads?.(new Set([parent]), 'exact')
  return false
}

/** Whether an event inside the link's target would name the target's real path. */
function isLinkTargetWatched(
  args: ProcessFileExplorerFsPayloadArgs,
  index: ReadonlyMap<string, string>,
  rootKey: string,
  parent: string,
  target: TreeNode['symlinkTarget']
): target is NonNullable<TreeNode['symlinkTarget']> {
  const { cache, currentWorktreePath, isDirLoadOutstanding } = args
  return (
    !!target &&
    !invalidatedTargets.has(target) &&
    !cache[parent].error &&
    !isDirLoadOutstanding?.(parent) &&
    // The WSL poll sees only two levels, so an event may never name the target.
    !isWslUncPath(target.path) &&
    isCoveredByRecursiveWatch(target.path, currentWorktreePath) &&
    isPlainDirectory(target.path, rootKey, args, index)
  )
}

/** Worktree events can name a real folder rather than any of its open aliases. */
function addLinkedFolderReads(
  args: ProcessFileExplorerFsPayloadArgs,
  index: ReadonlyMap<string, string>,
  rootKey: string,
  changed: ReadonlySet<string>,
  dirs: Set<string>,
  aliasDirs: Set<string>,
  fullRefresh: boolean
): 'full' | 'linked' | 'none' {
  const { cache, currentWorktreePath, expanded, displayRootPath } = args
  const parents = Array.from(index.values()).filter(
    (path) => cachedLinks(cache[path].children).length
  )
  if (!parents.length) {
    return 'none'
  }

  const ancestors = new Set<string>()
  for (const path of changed) {
    forEachPathPrefix(parentPathKey(normalizeRuntimePathForComparison(path)), (prefix) => {
      ancestors.add(prefix)
    })
  }
  const replaced = createSubtreeMatcher(changed)
  const affected = new Set<string>()
  let full = false
  let linked = false
  for (const parent of parents) {
    // Steady overflow would otherwise cancel every read of a shown parent.
    const rereadByFullRefresh =
      fullRefresh &&
      isExplorerDirectoryVisible(parent, expanded, displayRootPath ?? null, currentWorktreePath)
    for (const row of cachedLinks(cache[parent].children)) {
      const key = normalizeRuntimePathForComparison(row.path)
      const target = row.symlinkTarget
      const listed = index.has(key) || expanded.has(row.path) || row.path === displayRootPath
      // Even a closed alias can be the old side of a buffered rename.
      const linkChanged = replaced(row.path)
      full ||= ancestors.has(key) || (listed && linkChanged)
      if (linkChanged || (target && replaced(target.path))) {
        full = rereadChangedLink(args, parent, target, rootKey, rereadByFullRefresh) || full
        linked = true
        dirs.add(parent)
      }
      if (!listed) {
        continue
      }
      linked = true
      if (isLinkTargetWatched(args, index, rootKey, parent, target)) {
        if (!ancestors.has(normalizeRuntimePathForComparison(target.path))) {
          continue
        }
      } else {
        // A missing or replaced target can change the link row itself.
        dirs.add(parent)
      }
      affected.add(row.path)
    }
  }
  if (full) {
    return 'full'
  }
  if (!linked) {
    return 'none'
  }
  const inAlias = affected.size ? createSubtreeMatcher(affected) : null
  if (hasUncachedFolderToRead(args, ancestors, inAlias)) {
    return 'full'
  }
  if (inAlias) {
    for (const path of index.values()) {
      if (inAlias(path)) {
        dirs.add(path)
        aliasDirs.add(path)
      }
    }
  }
  return 'linked'
}

/** A first read may already be running before the cache renders its pending entry. */
function hasUncachedFolderToRead(
  { cache, expanded, displayRootPath }: ProcessFileExplorerFsPayloadArgs,
  ancestors: ReadonlySet<string>,
  inAlias: ((path: string) => boolean) | null
): boolean {
  const pending = (path: string): boolean =>
    !(path in cache) &&
    (ancestors.has(normalizeRuntimePathForComparison(path)) || !!inAlias?.(path))
  if (displayRootPath && pending(displayRootPath)) {
    return true
  }
  for (const path of expanded) {
    if (pending(path)) {
      return true
    }
  }
  return false
}

function scheduleDirectoryReads(
  args: ProcessFileExplorerFsPayloadArgs,
  dirsToRefresh: ReadonlySet<string>,
  aliasDirs: ReadonlySet<string>,
  batch: BatchStructure,
  rootKey: string,
  hasLinkedFolders: boolean
): void {
  const { cache, currentWorktreePath, expanded, displayRootPath, fromLinkedFolder, refreshDir } =
    args
  const deferred: string[] = []
  for (const dirPath of dirsToRefresh) {
    const isRoot = normalizeRuntimePathForComparison(dirPath) === rootKey
    // The root's own read reports it missing; a dir the batch ends without, or a collapsed child
    // of a replaced folder, is not read.
    if (
      isRoot ||
      (dirPath in cache &&
        batch.fateOf(dirPath) !== 'removed' &&
        (expanded.has(dirPath) ||
          dirPath === displayRootPath ||
          !batch.isInsideReplacedFolder(dirPath)))
    ) {
      if (
        !isRoot &&
        (hasLinkedFolders || fromLinkedFolder) &&
        !isExplorerDirectoryVisible(dirPath, expanded, displayRootPath ?? null, currentWorktreePath)
      ) {
        deferred.push(dirPath)
      } else {
        refreshDir(dirPath, aliasDirs.has(dirPath))
      }
    }
  }
  if (deferred.length) {
    args.markDirsStale(deferred)
  }
}

function isKnownRegularFileUpdateChild(
  evt: FsChangeEvent,
  updatedChild: TreeNode | undefined
): boolean {
  return (
    evt.kind === 'update' &&
    evt.isDirectory !== true &&
    updatedChild !== undefined &&
    !updatedChild.isDirectory &&
    updatedChild.isSymlink === false
  )
}

export function omitKnownCachedRegularFileUpdates(
  events: readonly FsChangeEvent[],
  cache: Record<string, DirCache>,
  worktreePath: string
): FsChangeEvent[] {
  let cachedDirPathIndex: ReadonlyMap<string, string> | undefined
  const cachePathIndex = (): ReadonlyMap<string, string> =>
    (cachedDirPathIndex ??= createCachedDirPathIndex(cache))
  return events.filter((evt) => {
    if (evt.kind !== 'update' || evt.isDirectory === true) {
      return true
    }
    const normalizedPath = canonicalizeFileExplorerWatchPath(worktreePath, evt.absolutePath)
    if (!normalizedPath) {
      return true
    }
    const cachedParent = resolveCachedDirPath(
      cache,
      parentDirForWatchPath(normalizedPath),
      worktreePath,
      cachePathIndex
    )
    return (
      !cachedParent ||
      !isKnownRegularFileUpdateChild(evt, cachedDirectoryChild(cache, cachedParent, normalizedPath))
    )
  })
}

/** What the events of one batch ask to read again. */
type EventReads = {
  args: ProcessFileExplorerFsPayloadArgs
  batch: BatchStructure
  dirsToRefresh: Set<string>
  /** A folder recreated without a delete event keeps its cached row (and any read error) until reread. */
  createdCachedDirs: Set<string>
  changed: Set<string>
  cachedDirAt: (path: string) => string | null
}

function collectEventReads(
  evt: FsChangeEvent,
  path: string,
  rootKey: string,
  reads: EventReads
): void {
  const { args, batch, dirsToRefresh, createdCachedDirs, changed, cachedDirAt } = reads
  const cachedParent = cachedDirAt(parentDirForWatchPath(path))
  const updatedChild =
    evt.kind === 'update' && cachedParent
      ? cachedDirectoryChild(args.cache, cachedParent, path)
      : undefined
  if (!isKnownRegularFileUpdateChild(evt, updatedChild) && !args.fromLinkedFolder) {
    changed.add(path)
  }

  if (evt.kind === 'delete') {
    // Files are never dirCache or expandedDirs keys, so purging a deleted file path is a no-op.
    batch.remove(path)
    if (normalizeRuntimePathForComparison(path) === rootKey) {
      // The root's own read relists it or reports it missing.
      dirsToRefresh.add(args.currentWorktreePath)
    }
    if (cachedParent) {
      dirsToRefresh.add(cachedParent)
    }
  } else if (evt.kind === 'create' || evt.kind === 'rename') {
    // Refresh create/rename parents immediately (#10264); case-insensitive lookup covers Windows watcher casing drift.
    if (cachedParent) {
      dirsToRefresh.add(cachedParent)
    }
    if (evt.kind === 'rename') {
      collectRenameReads(evt, path, reads)
      return
    }
    const cachedCreatedDir = evt.isDirectory !== false ? cachedDirAt(path) : null
    if (cachedCreatedDir) {
      createdCachedDirs.add(cachedCreatedDir)
    }
    batch.create(path, evt.isDirectory)
  } else if (evt.kind === 'update') {
    collectUpdateReads(evt, path, cachedParent, updatedChild, reads)
  }
}

function collectRenameReads(
  evt: FsChangeEvent,
  path: string,
  { args, batch, dirsToRefresh, changed, cachedDirAt }: EventReads
): void {
  const { currentWorktreePath, fromLinkedFolder, isDirLoadOutstanding } = args
  const oldPath = evt.oldAbsolutePath
    ? canonicalizeFileExplorerWatchPath(currentWorktreePath, evt.oldAbsolutePath)
    : null
  if (oldPath) {
    if (!fromLinkedFolder) {
      changed.add(oldPath)
    }
    batch.remove(oldPath)
    const cachedOldParent = cachedDirAt(parentDirForWatchPath(oldPath))
    if (cachedOldParent) {
      dirsToRefresh.add(cachedOldParent)
    }
  }
  // A rename onto a listed dir, or one still being read, replaces that tree.
  if (cachedDirAt(path) || isDirLoadOutstanding?.(path)) {
    batch.remove(path)
  }
  batch.create(path, evt.isDirectory)
}

function collectUpdateReads(
  evt: FsChangeEvent,
  path: string,
  cachedParent: string | null,
  updatedChild: TreeNode | undefined,
  { dirsToRefresh, cachedDirAt }: EventReads
): void {
  const cachedDir = cachedDirAt(path)
  // The parent owns the row type. A replacement can arrive as just one update.
  if (
    cachedParent &&
    updatedChild &&
    !updatedChild.isSymlink &&
    evt.isDirectory !== undefined &&
    updatedChild.isDirectory !== evt.isDirectory
  ) {
    dirsToRefresh.add(cachedParent)
  }
  if (evt.isDirectory !== false && cachedDir) {
    dirsToRefresh.add(cachedDir)
  } else if (cachedParent && !updatedChild) {
    // Windows can classify a new file as an update.
    dirsToRefresh.add(cachedParent)
  }
}

/** Applies a watch batch; returns what it purged so callers can hide it from a stale snapshot. */
export function processFileExplorerFsPayload(
  args: ProcessFileExplorerFsPayloadArgs
): FileExplorerBatchPurge | null {
  const { payload, currentWorktreePath, cache, refreshTree } = args
  if (
    normalizeRuntimePathForComparison(payload.worktreePath) !==
    normalizeRuntimePathForComparison(currentWorktreePath)
  ) {
    return null
  }

  let cachedDirKeys: string[] | undefined
  let cachedDirPathIndex: ReadonlyMap<string, string> | undefined
  const cacheKeys = (): string[] => (cachedDirKeys ??= Object.keys(cache))
  const cachePathIndex = (): ReadonlyMap<string, string> =>
    (cachedDirPathIndex ??= createCachedDirPathIndex(cache, cacheKeys()))
  const batch = createBatchStructure()
  const reads: EventReads = {
    args,
    batch,
    dirsToRefresh: new Set(),
    createdCachedDirs: new Set(),
    changed: new Set(),
    cachedDirAt: (path) => resolveCachedDirPath(cache, path, currentWorktreePath, cachePathIndex)
  }
  const { dirsToRefresh, createdCachedDirs, changed } = reads
  const rootKey = normalizeRuntimePathForComparison(
    normalizeExplorerAbsolutePath(currentWorktreePath)
  )
  let needsFullRefresh = false

  for (const evt of payload.events) {
    if (evt.kind === 'overflow') {
      needsFullRefresh = true
      continue
    }

    const normalizedPath = canonicalizeFileExplorerWatchPath(currentWorktreePath, evt.absolutePath)
    if (!normalizedPath) {
      continue
    }

    collectEventReads(evt, normalizedPath, rootKey, reads)
  }

  const purged = reconcileFileExplorerWatchSubtrees(args, batch, cachePathIndex, cacheKeys)

  if (needsFullRefresh) {
    changed.add(currentWorktreePath)
  }
  const aliasDirs = new Set<string>()
  const links = changed.size
    ? addLinkedFolderReads(
        args,
        cachePathIndex(),
        rootKey,
        changed,
        dirsToRefresh,
        aliasDirs,
        needsFullRefresh
      )
    : 'none'
  // A delete+create pair already rereads the recreated tree; a bare create must reread the folder it names.
  const bareCreatedDirs = new Set(
    [...createdCachedDirs].filter((dirPath) => batch.fateOf(dirPath) === 'untouched')
  )
  const inBareCreatedDir = createSubtreeMatcher(bareCreatedDirs)
  if (
    needsFullRefresh ||
    links === 'full' ||
    // The folder may be a replacement, so its cached descendants need rereading too.
    (links === 'linked' &&
      bareCreatedDirs.size > 0 &&
      cacheKeys().some((dirPath) => inBareCreatedDir(parentDirForWatchPath(dirPath))))
  ) {
    refreshTree()
    return purged
  }
  for (const dirPath of bareCreatedDirs) {
    dirsToRefresh.add(dirPath)
  }

  scheduleDirectoryReads(args, dirsToRefresh, aliasDirs, batch, rootKey, links === 'linked')
  return purged
}
