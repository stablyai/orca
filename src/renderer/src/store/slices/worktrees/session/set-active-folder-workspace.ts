import type { WorktreeSlice } from '../worktree-slice-contract'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { createSetActiveWorktree } from './set-active-worktree'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createSetActiveFolderWorkspace(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['setActiveFolderWorkspace'] {
  const activateWorkspace = createSetActiveWorktree(set, get)
  return (folderWorkspaceId, executionHostId, options) => {
    const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
    if (!findKnownWorktreeById(get(), workspaceKey, executionHostId)) {
      return false
    }
    return activateWorkspace(workspaceKey, executionHostId, options)
  }
}
