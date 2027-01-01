import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { DirCache, UseFileExplorerTreeResult } from '@/lib/files/explorer/file-explorer-types'
import {
  fileExplorerTreeOwner,
  peekFileExplorerTree
} from '@/lib/files/explorer/file-explorer-worktree-snapshots'

/** The workspace the tree last reset for, as its props name it. */
export type FileExplorerListedWorkspace = {
  worktreeId: string | null | undefined
  worktreePath: string | null
  hostId?: ExecutionHostId
}

const NO_LISTINGS: Record<string, DirCache> = {}

/** The listings to paint and whose they are. The tree resets after a switch commits, so until then
 *  they are the workspace's saved ones, never those of the workspace being left. */
export function useFileExplorerShownListings(
  tree: Pick<UseFileExplorerTreeResult, 'dirCache' | 'sourceWorkspaceId'>,
  listedFor: FileExplorerListedWorkspace | null,
  worktreeId: string | null | undefined,
  worktreePath: string | null,
  hostId?: ExecutionHostId
): Pick<UseFileExplorerTreeResult, 'shownDirCache' | 'sourceWorkspaceId'> {
  const followSymlinks = useAppStoreKey(
    'settings',
    (settings) => settings?.followSymlinkedDirectories ?? false
  )
  if (
    listedFor?.worktreeId === worktreeId &&
    listedFor?.worktreePath === worktreePath &&
    listedFor?.hostId === hostId
  ) {
    return { shownDirCache: tree.dirCache, sourceWorkspaceId: tree.sourceWorkspaceId }
  }
  const saved = peekFileExplorerTree(
    fileExplorerTreeOwner(worktreeId, worktreePath, followSymlinks, hostId)
  )
  return {
    shownDirCache: saved ?? NO_LISTINGS,
    sourceWorkspaceId: saved ? worktreeId?.trim() || null : null
  }
}
