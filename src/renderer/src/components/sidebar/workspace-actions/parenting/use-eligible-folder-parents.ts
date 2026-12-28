import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatusesWhen } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeRequestOrGroup } from '../../../../../../shared/folder-workspaces/thread-home'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getEligibleFolderParents, storeAcceptsFolderParentIn } from './worktree-parent-candidates'

const NO_FOLDER_PARENTS: Worktree[] = []

function eligibleFolderParents(
  child: Worktree,
  folderWorkspaces: readonly FolderWorkspace[] | undefined,
  currentParentWorkspaceKey: string | undefined,
  runtimeStatusByEnvironmentId: RuntimeStatuses
): Worktree[] {
  return folderWorkspaces?.length
    ? getEligibleFolderParents({
        child,
        folderRows: folderWorkspaces.map((folder) => getFolderWorkspaceWorktree(folder)),
        currentParentWorkspaceKey,
        storeAcceptsFolderParent: storeAcceptsFolderParentIn(runtimeStatusByEnvironmentId)
      })
    : NO_FOLDER_PARENTS
}

/** Folder workspaces a sidebar drop may nest `child` under, read once from the store at drop time
 * instead of re-rendering on every lineage or runtime status change. Its current folder stays a
 * target, as a worktree parent does: dropping a child back on its own folder keeps it there. */
export function getDropFolderParentsInState(
  state: AppState,
  statuses: RuntimeStatuses,
  child: Worktree
): Worktree[] {
  // "No project" cards nest nothing, so a drop there would save a parent the list never shows.
  const folders = selectFolderWorkspaces(state)?.filter(
    ({ projectGroupId }) => !isThreadHomeRequestOrGroup(projectGroupId)
  )
  return eligibleFolderParents(child, folders, undefined, statuses)
}

/** Folder workspaces Set Parent offers `child`; the menu gate, the picker and a sidebar drop read
 * the same policy. */
export function useEligibleFolderParents(child: Worktree | undefined, enabled = true): Worktree[] {
  const inputs = useAppStoreWithHostStatusesWhen(
    enabled && child !== undefined,
    (state, statuses) => ({
      folders: selectFolderWorkspaces(state),
      currentParentWorkspaceKey: child
        ? state.workspaceLineageByChildKey[worktreeWorkspaceKey(child.id)]?.parentWorkspaceKey
        : undefined,
      statuses
    }),
    null,
    shallow
  )
  return useMemo(
    () =>
      child && inputs
        ? eligibleFolderParents(
            child,
            inputs.folders,
            inputs.currentParentWorkspaceKey,
            inputs.statuses
          )
        : NO_FOLDER_PARENTS,
    [child, inputs]
  )
}
