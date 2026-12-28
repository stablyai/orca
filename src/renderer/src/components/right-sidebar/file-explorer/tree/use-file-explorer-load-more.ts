import type { Dispatch, RefObject, SetStateAction } from 'react'
import { useCallback, useEffect } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerRowProjection } from './file-explorer-row-projection'
import type { FileExplorerDirLoadTracker } from './file-explorer-dir-load-tracker'
import type { FileExplorerLoadingDirsUpdater } from './file-explorer-dir-load-state'
import { loadMoreFileExplorerDir } from './file-explorer-dir-pages'

/** Read the next page this many rows before a partly listed folder's last row scrolls into view. */
const LOAD_AHEAD_ROWS = 50

/** Folders the tree currently lists children for. */
type ShownFolders = { expanded: ReadonlySet<string>; displayRootPath: string | null }

/** Row of the last listed child that has one; hidden entries have none. */
function lastShownChildIndex(
  children: DirCache['children'],
  rowProjection: Pick<FileExplorerRowProjection, 'getIndexByPath'>
): number | null {
  for (let i = children.length - 1; i >= 0; i--) {
    const index = rowProjection.getIndexByPath(children[i].path)
    if (index !== null) {
      return index
    }
  }
  return null
}

/** Partly listed folders whose last shown row is within `LOAD_AHEAD_ROWS` of the rendered range. */
export function fileExplorerDirsDueForMore(
  dirCache: Readonly<Record<string, DirCache>>,
  loadingDirPaths: ReadonlySet<string>,
  rowProjection: Pick<FileExplorerRowProjection, 'getIndexByPath'>,
  renderedEndIndex: number,
  /** Null while a name filter builds the rows: then only the last listed row counts. */
  shown: ShownFolders | null = null
): string[] {
  const due: string[] = []
  for (const [dirPath, cache] of Object.entries(dirCache)) {
    if (!cache.more || cache.error !== undefined || loadingDirPaths.has(dirPath)) {
      continue
    }
    // A collapsed or filtered-out folder shows no children, so it waits for expand.
    const open =
      shown !== null &&
      (dirPath === shown.displayRootPath ||
        (shown.expanded.has(dirPath) && rowProjection.getIndexByPath(dirPath) !== null))
    const last = cache.children.at(-1)
    const lastIndex = open
      ? lastShownChildIndex(cache.children, rowProjection)
      : last
        ? rowProjection.getIndexByPath(last.path)
        : null
    // Why: with every listed child hidden there is no row to scroll to, so read on now.
    if (lastIndex === null) {
      if (open) {
        due.push(dirPath)
      }
    } else if (renderedEndIndex >= 0 && lastIndex <= renderedEndIndex + LOAD_AHEAD_ROWS) {
      due.push(dirPath)
    }
  }
  return due
}

/** Lists more of a big remote folder as its end scrolls near, or as soon as it is expanded short. */
export function useFileExplorerLoadMore({
  virtualizer,
  rowProjection,
  dirCache,
  loadingDirPaths,
  loadMoreDir,
  expanded,
  displayRootPath,
  hasNameFilterQuery
}: {
  virtualizer: Pick<Virtualizer<HTMLDivElement, Element>, 'range'>
  rowProjection: FileExplorerRowProjection
  dirCache: Record<string, DirCache>
  loadingDirPaths: ReadonlySet<string>
  loadMoreDir: (dirPath: string) => Promise<void>
  expanded: ReadonlySet<string>
  displayRootPath: string | null
  hasNameFilterQuery: boolean
}): void {
  const renderedEndIndex = virtualizer.range?.endIndex ?? -1
  useEffect(() => {
    for (const dirPath of fileExplorerDirsDueForMore(
      dirCache,
      loadingDirPaths,
      rowProjection,
      renderedEndIndex,
      hasNameFilterQuery ? null : { expanded, displayRootPath }
    )) {
      void loadMoreDir(dirPath)
    }
  }, [
    renderedEndIndex,
    dirCache,
    loadingDirPaths,
    rowProjection,
    loadMoreDir,
    expanded,
    displayRootPath,
    hasNameFilterQuery
  ])
}

/** The tree's `loadMoreDir`: reads through the tree's own refs so it sees the latest cache. */
export function useFileExplorerLoadMoreDir({
  activeWorktreeId,
  worktreePath,
  dirCacheRef,
  loadingDirPathsRef,
  dirLoadTracker,
  setDirCache,
  updateLoadingDirPaths
}: {
  activeWorktreeId: string | null | undefined
  worktreePath: string | null
  dirCacheRef: RefObject<Record<string, DirCache>>
  loadingDirPathsRef: RefObject<ReadonlySet<string>>
  dirLoadTracker: FileExplorerDirLoadTracker
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  updateLoadingDirPaths: FileExplorerLoadingDirsUpdater
}): (dirPath: string) => Promise<void> {
  return useCallback(
    (dirPath: string) =>
      loadMoreFileExplorerDir({
        dirPath,
        activeWorktreeId,
        worktreePath,
        dirCache: dirCacheRef.current,
        loadingDirPaths: loadingDirPathsRef.current,
        dirLoadTracker,
        setDirCache,
        updateLoadingDirPaths
      }),
    [
      activeWorktreeId,
      worktreePath,
      dirCacheRef,
      loadingDirPathsRef,
      dirLoadTracker,
      setDirCache,
      updateLoadingDirPaths
    ]
  )
}
