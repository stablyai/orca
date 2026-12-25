import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceWorktreeHostId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'

type PickableWorktree = {
  id: string
  hostId?: string
  isArchived?: boolean
  removing?: true
  removalRecorded?: true
  lastActivityAt?: number
}

/** A workspace to show a plugin beside when none is: this machine's most recently active
 *  worktree, else its first folder workspace. */
export function pickWorkspaceToShow(
  worktrees: readonly PickableWorktree[],
  folderWorkspaces:
    | readonly Pick<FolderWorkspace, 'id' | 'executionHostId' | 'connectionId' | 'isArchived'>[]
    | undefined
): string | null {
  const isLocal = (hostId: string | undefined): boolean =>
    hostId === undefined || hostId === LOCAL_EXECUTION_HOST_ID
  const worktree = worktrees
    .filter((each) => !each.isArchived && !isWorktreeRetiredByRemoval(each) && isLocal(each.hostId))
    .reduce<PickableWorktree | null>(
      (best, each) =>
        !best || (each.lastActivityAt ?? 0) > (best.lastActivityAt ?? 0) ? each : best,
      null
    )
  if (worktree) {
    return worktree.id
  }
  const folder = (folderWorkspaces ?? []).find(
    (each) => !each.isArchived && isLocal(getFolderWorkspaceWorktreeHostId(each))
  )
  return folder ? folderWorkspaceKey(folder.id) : null
}
