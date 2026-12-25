import { useAppStore } from '@/store/index'
import { getRelativePathInsideRoot, joinPath } from '@/lib/path'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import { sortDirEntries } from '../../../../../../shared/file-listing/file-name-sort'
import { isTimeSortBy } from '../../../../../../shared/file-listing/file-explorer-sort'
import { getFileExplorerSortOrder } from './file-explorer-sort-store'
import {
  readRuntimeDirectoryPage,
  runtimeDirectoryPagesSupported
} from '@/runtime/files/reads/runtime-directory-page-client'
import { readUserOpenedDirectory } from '@/lib/files/access/user-opened-local-path'
import {
  FILE_READ_DIR_MAX_PAGE_ENTRIES,
  isDirListingTooLargeForRemoteError,
  type DirEntryCursor
} from '../../../../../../shared/file-listing/file-dir-page'
import type {
  DirCache,
  FileExplorerDirMore,
  FileExplorerOperationOwner,
  TreeNode
} from './file-explorer-types'
import { shouldIncludeFileExplorerEntry } from './file-explorer-entries'
import { parentDirForWatchPath, resolveCachedDirPath } from '../watching/file-explorer-watch-path'
import {
  getFileExplorerOperationOwner,
  getFileExplorerOwnerUnresolvedMessage,
  getFileExplorerOperationRoute
} from '../navigation/file-explorer-operation-owner'

/** Entries per page of a folder too big for one remote reply; smaller folders still list whole. */
export const FILE_EXPLORER_DIR_PAGE_ENTRIES = FILE_READ_DIR_MAX_PAGE_ENTRIES

export type FileExplorerDirectoryListing = {
  entries: DirEntry[]
  operationOwner: FileExplorerOperationOwner
  more?: FileExplorerDirMore
  paged?: true
  /** Listed through a folder link that leads out of the project. */
  outsideProject?: true
  /** Listed with includeMetadata: true. */
  metadataRequested?: true
}

export function fileExplorerEntriesToTreeNodes(
  entries: DirEntry[],
  dirPath: string,
  depth: number,
  worktreePath: string | null,
  operationOwner: FileExplorerOperationOwner,
  outsideProject = false
): TreeNode[] {
  return entries.filter(shouldIncludeFileExplorerEntry).map((entry) => {
    const path = joinPath(dirPath, entry.name)
    return {
      name: entry.name,
      path,
      relativePath: getRelativePathInsideRoot(path, worktreePath) ?? entry.name,
      isDirectory: entry.isDirectory,
      isSymlink: entry.isSymlink,
      ...(entry.mtimeMs !== undefined ? { mtimeMs: entry.mtimeMs } : {}),
      ...(entry.birthtimeMs !== undefined ? { birthtimeMs: entry.birthtimeMs } : {}),
      depth: depth + 1,
      operationOwner,
      ...(outsideProject ? { outsideProject: true as const } : {})
    }
  })
}

// Without followSymlinks, re-reading a parent lists opened folder links as files (#29069).
export function keepOpenedDirectoryLinks(
  previousChildren: readonly TreeNode[] | undefined,
  nextChildren: TreeNode[],
  dirCache: Readonly<Record<string, DirCache>>
): TreeNode[] {
  const openedLinks = new Map<string, string>()
  for (const child of previousChildren ?? []) {
    const cachedLink = dirCache[child.path]
    // Failed/pending reads and other-host listings do not prove a folder link was opened.
    if (
      child.isSymlink &&
      child.isDirectory &&
      child.operationOwner &&
      child.operationOwner.kind !== 'unresolved' &&
      cachedLink?.operationOwner &&
      cachedLink.error === undefined &&
      JSON.stringify(child.operationOwner) === JSON.stringify(cachedLink.operationOwner)
    ) {
      openedLinks.set(child.path, JSON.stringify(child.operationOwner))
    }
  }
  if (openedLinks.size === 0) {
    return nextChildren
  }
  return nextChildren.map((child) =>
    child.isSymlink &&
    !child.isDirectory &&
    child.operationOwner !== undefined &&
    openedLinks.get(child.path) === JSON.stringify(child.operationOwner)
      ? { ...child, isDirectory: true, isDirectoryFromOpenedLink: true }
      : child
  )
}

export function clearFailedOpenedDirectoryLink(
  cache: Record<string, DirCache>,
  linkPath: string
): Record<string, DirCache> {
  const parentPath = resolveCachedDirPath(cache, parentDirForWatchPath(linkPath))
  if (!parentPath) {
    return cache
  }
  const parent = cache[parentPath]
  let changed = false
  const children = parent.children.map((child) => {
    if (child.path !== linkPath || !child.isSymlink || !child.isDirectoryFromOpenedLink) {
      return child
    }
    changed = true
    return { ...child, isDirectory: false, isDirectoryFromOpenedLink: false }
  })
  return changed ? { ...cache, [parentPath]: { ...parent, children } } : cache
}

export function markOpenedPathAsDirectory(
  cache: Record<string, DirCache>,
  path: string
): Record<string, DirCache> {
  let changed = false
  const next: Record<string, DirCache> = {}
  for (const [dirPath, dir] of Object.entries(cache)) {
    let dirChanged = false
    const children = dir.children.map((child) => {
      if (child.path !== path || child.isDirectory) {
        return child
      }
      changed = true
      dirChanged = true
      return { ...child, isDirectory: true, isDirectoryFromOpenedLink: child.isSymlink === true }
    })
    next[dirPath] = dirChanged ? { ...dir, children } : dir
  }
  return changed ? next : cache
}

/** A gesture, a listed link row, or an already-outside listing may follow a project folder link; a folder that only became a link stays refused until clicked. */
export function canFollowFolderLink(
  cache: Readonly<Record<string, DirCache>>,
  dirPath: string,
  gesture: boolean | undefined
): boolean {
  const parent = cache[parentDirForWatchPath(dirPath)]
  return (
    gesture === true ||
    cache[dirPath]?.outsideProject === true ||
    parent?.outsideProject === true ||
    parent?.children.some((child) => child.path === dirPath && child.isSymlink === true) === true
  )
}

/** Explorer-opened tabs for outside-project rows store absolute paths so they keep user-named access. */
export function fileExplorerNodeTabRelativePath(node: TreeNode): string {
  return node.outsideProject ? node.path : node.relativePath
}

/**
 * Lists `dirPath` whole, as always. Only a remote folder too big for one reply is listed in pages:
 * from just after `after` until at least `minEntries` are read, so a refresh does not shrink the tree.
 */
export async function readFileExplorerDirectory(
  activeWorktreeId: string | null | undefined,
  worktreePath: string | null,
  dirPath: string,
  options: {
    wakeWslDistro?: boolean
    paged?: boolean
    after?: DirEntryCursor
    minEntries?: number
    followProjectFolderLink?: boolean
  } = {}
): Promise<FileExplorerDirectoryListing> {
  const operationOwner = getFileExplorerOperationOwner(activeWorktreeId)
  const route = getFileExplorerOperationRoute(operationOwner)
  if (!route) {
    throw new Error(getFileExplorerOwnerUnresolvedMessage())
  }
  const context = {
    target: route.target,
    worktreeId: activeWorktreeId,
    worktreePath,
    connectionId: route.connectionId
  }
  const includeMetadata = isTimeSortBy(getFileExplorerSortOrder().by)
  const readOptions = {
    ...(useAppStore.getState().settings?.followSymlinkedDirectories
      ? { followSymlinks: true }
      : {}),
    ...(includeMetadata ? { includeMetadata: true } : {}),
    ...(options.wakeWslDistro === undefined ? {} : { wakeWslDistro: options.wakeWslDistro })
  }
  if (!options.paged && !options.after) {
    try {
      // Older remote hosts may return lexical order; adaptive sorting keeps already-sorted local listings cheap.
      const whole = await readUserOpenedDirectory(context, dirPath, {
        ...readOptions,
        ...(options.followProjectFolderLink ? { followProjectFolderLink: true } : {})
      })
      return {
        entries: sortDirEntries(whole.entries),
        operationOwner,
        ...(whole.escapesWorktree ? { outsideProject: true as const } : {}),
        ...(includeMetadata ? { metadataRequested: true as const } : {})
      }
    } catch (error) {
      if (
        !isDirListingTooLargeForRemoteError(error) ||
        !runtimeDirectoryPagesSupported(context, dirPath)
      ) {
        throw error
      }
    }
  }
  const wanted = Math.max(options.minEntries ?? 0, FILE_EXPLORER_DIR_PAGE_ENTRIES)
  let entries: DirEntry[] = []
  let after = options.after
  let hasMore: boolean
  do {
    const page = await readRuntimeDirectoryPage(
      context,
      dirPath,
      { ...(after ? { after } : {}), limit: FILE_EXPLORER_DIR_PAGE_ENTRIES },
      readOptions
    )
    entries = entries.length === 0 ? page.entries : entries.concat(page.entries)
    const last = page.entries.at(-1)
    hasMore = page.hasMore && last !== undefined
    after = last ? { name: last.name, isDirectory: last.isDirectory } : after
  } while (hasMore && entries.length < wanted)
  return {
    entries: sortDirEntries(entries),
    operationOwner,
    paged: true,
    ...(hasMore && after ? { more: { after } } : {}),
    ...(includeMetadata ? { metadataRequested: true as const } : {})
  }
}
