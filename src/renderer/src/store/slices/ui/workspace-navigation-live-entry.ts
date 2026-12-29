import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { WindowOwnershipSnapshot } from '../../../../../shared/window-ownership/window-claims'
import { findFirstIndexedWorktree } from '../../../lib/workspace/ownership/worktree-runtime-owner-index'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { findFolderWorkspaceRecord } from '../../workspaces/catalog/folder-workspace-record-index'
import type { AppState } from '../../types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

type WorkspaceCatalog = Pick<AppState, 'folderWorkspaces' | 'worktreesByRepo'>

/** True when a workspace history entry still exists and is owned by the current window. */
export function isLiveWorkspaceHistoryEntry(
  entry: string,
  state: WorkspaceCatalog,
  ownershipSnapshot?: WindowOwnershipSnapshot
): boolean {
  const workspaceScope = parseWorkspaceKey(entry)
  if (workspaceScope?.type === 'folder') {
    const folder = findFolderWorkspaceRecord(
      selectFolderWorkspaces(state),
      workspaceScope.folderWorkspaceId
    )
    return (
      folder !== undefined &&
      isWorkspaceOwnedByThisWindow(entry, folder.executionHostId ?? null, ownershipSnapshot)
    )
  }
  const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state), entry)
  return (
    worktree !== undefined &&
    isWorkspaceOwnedByThisWindow(entry, worktree.hostId ?? null, ownershipSnapshot)
  )
}
