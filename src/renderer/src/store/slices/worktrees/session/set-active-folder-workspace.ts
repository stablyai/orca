import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { createSetActiveWorktree } from './set-active-worktree'

export function createSetActiveFolderWorkspace(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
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
