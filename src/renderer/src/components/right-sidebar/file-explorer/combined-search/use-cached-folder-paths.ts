import { useEffect, useMemo, useState } from 'react'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { getRuntimeGitIgnoredPaths } from '@/runtime/source-control/git/runtime-git-status-client'
import {
  buildIgnoredSet,
  isPathIgnored
} from '../../../../../../shared/git/status/git-path-decoration'
import { useFileListOperationOwner } from '@/lib/files/explorer/file-explorer-operation-owner'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import { getWorktreeGitOwnerTarget } from '../../source-control/sync/worktree-git-owner-target'
import { collectListedFolders } from './listed-folder-paths'

const NO_FOLDERS: string[] = []
/** Bounds the ignore check; the directory walk covers the rest when it settles. */
const MAX_CHECKED_FOLDERS = 1_000

/** Folders the tree has listed, without the ignored ones, for what the search's walk has not listed. */
export function useCachedFolderPaths({
  enabled,
  activeWorktreeId,
  worktreePath,
  dirCache,
  treeIgnoredSet,
  hideIgnored,
  linksOnly = false
}: {
  enabled: boolean
  activeWorktreeId: string | null
  worktreePath: string | null
  dirCache: Record<string, DirCache>
  /** Ignored paths the tree already checked. */
  treeIgnoredSet?: Set<string>
  hideIgnored: boolean
  /** Only folder links and the folders below them, which a complete walk still skips. */
  linksOnly?: boolean
}): string[] {
  const operationOwner = useFileListOperationOwner(activeWorktreeId)
  const candidates = useMemo(() => {
    if (!enabled) {
      return NO_FOLDERS
    }
    const folders = collectListedFolders(dirCache, worktreePath, {
      operationOwner,
      ignoredSet: hideIgnored ? treeIgnoredSet : undefined,
      linksOnly
    })
    return hideIgnored ? folders.slice(0, MAX_CHECKED_FOLDERS) : folders
  }, [dirCache, enabled, hideIgnored, linksOnly, operationOwner, treeIgnoredSet, worktreePath])
  const scope = JSON.stringify([activeWorktreeId, worktreePath, operationOwner])
  const [checked, setChecked] = useState<{ scope: string; allowed: Set<string> } | null>(null)

  // Why: the tree checks only its visible rows, so a folder under a collapsed parent is unchecked.
  useEffect(() => {
    if (!hideIgnored || candidates.length === 0 || !activeWorktreeId || !worktreePath) {
      return
    }
    const target = getWorktreeGitOwnerTarget(activeWorktreeId)
    if (!target) {
      return
    }
    let canceled = false
    const connectionId = getConnectionId(activeWorktreeId) ?? undefined
    getRuntimeGitIgnoredPaths(
      { target, worktreeId: activeWorktreeId, worktreePath, connectionId },
      [...candidates]
    )
      .then((ignoredPaths) => {
        if (!canceled) {
          const ignoredSet = buildIgnoredSet(ignoredPaths, worktreePath)
          const allowed = candidates.filter((path) => !isPathIgnored(ignoredSet, path))
          setChecked({ scope, allowed: new Set(allowed) })
        }
      })
      // The folders stay out of the results; the walk still lists the ones that are not ignored.
      .catch(() => {})
    return () => {
      canceled = true
    }
  }, [activeWorktreeId, candidates, hideIgnored, scope, worktreePath])

  return useMemo(() => {
    if (!hideIgnored) {
      return candidates
    }
    const allowed = checked?.scope === scope ? checked.allowed : null
    return allowed ? candidates.filter((path) => allowed.has(path)) : NO_FOLDERS
  }, [candidates, checked, hideIgnored, scope])
}
