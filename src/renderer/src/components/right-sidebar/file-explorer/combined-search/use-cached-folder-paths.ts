import { useMemo } from 'react'
import {
  buildIgnoredSet,
  isPathIgnored
} from '../../../../../../shared/git/status/git-path-decoration'
import { useFileListOperationOwner } from '../navigation/file-explorer-operation-owner'
import type { DirCache } from '../tree/file-explorer-types'
import { useFileExplorerIgnoredPaths } from '../tree/use-file-explorer-ignored-paths'
import { collectListedFolders } from './listed-folder-paths'

const NO_FOLDERS: string[] = []
/** Bounds the ignore check; the directory walk covers the rest when it settles. */
const MAX_CHECKED_FOLDERS = 1_000

/** Folders the tree has listed, without the ignored ones, for a search whose walk is incomplete. */
export function useCachedFolderPaths({
  enabled,
  activeWorktreeId,
  worktreePath,
  dirCache,
  treeIgnoredSet,
  hideIgnored
}: {
  enabled: boolean
  activeWorktreeId: string | null
  worktreePath: string | null
  dirCache: Record<string, DirCache>
  /** Ignored paths the tree already checked. */
  treeIgnoredSet?: Set<string>
  hideIgnored: boolean
}): string[] {
  const operationOwner = useFileListOperationOwner(activeWorktreeId)
  const candidates = useMemo(() => {
    if (!enabled) {
      return NO_FOLDERS
    }
    const folders = collectListedFolders(dirCache, worktreePath, {
      operationOwner,
      ignoredSet: hideIgnored ? treeIgnoredSet : undefined
    })
    return hideIgnored ? folders.slice(0, MAX_CHECKED_FOLDERS) : folders
  }, [dirCache, enabled, hideIgnored, operationOwner, treeIgnoredSet, worktreePath])
  // Why: the tree checks only its visible rows, so a folder under a collapsed parent is unchecked.
  const ignoredPaths = useFileExplorerIgnoredPaths({
    activeWorktreeId,
    canLoadIgnoredPaths: hideIgnored && candidates.length > 0,
    relativePaths: candidates,
    shouldDebounceIgnoredQuery: false,
    worktreePath
  })
  return useMemo(() => {
    if (ignoredPaths.length === 0) {
      return candidates
    }
    const ignoredSet = buildIgnoredSet(ignoredPaths, worktreePath)
    return candidates.filter((path) => !isPathIgnored(ignoredSet, path))
  }, [candidates, ignoredPaths, worktreePath])
}
