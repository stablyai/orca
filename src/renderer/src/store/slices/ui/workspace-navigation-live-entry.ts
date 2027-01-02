import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { WindowOwnershipSnapshot } from '#shared/window-ownership/window-claims'
import { findFirstIndexedWorktree } from '../../../lib/workspace/ownership/worktree-runtime-owner-index'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { findFolderWorkspaceRecord } from '../../workspaces/catalog/folder-workspace-record-index'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import {
  selectWorkspaceByHostTarget,
  type WorkspaceRecordState
} from '../../workspaces/selection/workspace-host-target'
import { readWorkspaceHistoryEntry } from './workspace-navigation-workspace-entry'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

export type WorkspaceNavigationCatalog = WorkspaceRecordState

/** True when a workspace history entry still exists and is owned by the current window. */
export function isLiveWorkspaceHistoryEntry(
  entry: string,
  state: WorkspaceNavigationCatalog,
  ownershipSnapshot?: WindowOwnershipSnapshot
): boolean {
  const { worktreeId, executionHostId } = readWorkspaceHistoryEntry(entry)
  if (executionHostId) {
    const target = hostWorktreeTarget({ id: worktreeId, hostId: executionHostId })
    const worktree = selectWorkspaceByHostTarget(state, target)
    return (
      worktree !== undefined &&
      !isWorktreeRetiredByRemoval(worktree) &&
      isWorkspaceOwnedByThisWindow(worktreeId, executionHostId, ownershipSnapshot)
    )
  }
  const workspaceScope = parseWorkspaceKey(worktreeId)
  if (workspaceScope?.type === 'folder') {
    const folder = findFolderWorkspaceRecord(
      selectFolderWorkspaces(state),
      workspaceScope.folderWorkspaceId
    )
    return (
      folder !== undefined &&
      isWorkspaceOwnedByThisWindow(worktreeId, folder.executionHostId ?? null, ownershipSnapshot)
    )
  }
  const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state), worktreeId)
  return (
    worktree !== undefined &&
    !isWorktreeRetiredByRemoval(worktree) &&
    isWorkspaceOwnedByThisWindow(worktreeId, worktree.hostId ?? null, ownershipSnapshot)
  )
}
