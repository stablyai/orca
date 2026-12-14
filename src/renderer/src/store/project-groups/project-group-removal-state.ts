import { projectGroupHookTrustKey } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { AppState } from '../types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import { getProjectGroupSubtreeIds } from '../../../../shared/project/groups/project-groups'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { catalogOwnsHost } from './project-group-owner-routing'
import type { RepoSlice } from '../repos/repo-state'
import '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'

/** The owner's subtree for a delete, including children that must leave the group filter. */
export function ownerProjectGroupSubtreeIds(
  projectGroups: readonly ProjectGroup[],
  groupId: string,
  ownerHostId: ExecutionHostId | null
): ReadonlySet<string> {
  const ownerGroups = projectGroups.filter((group) =>
    ownerHostId ? catalogOwnsHost(ownerHostId, getRepoExecutionHostId(group)) : true
  )
  return getProjectGroupSubtreeIds(ownerGroups, groupId)
}

/**
 * Drop deleted-subtree ids from the group filter, keeping an id that still exists on another host.
 * `capturedDeletedIds` is the pre-await snapshot; `currentDeletedIds` covers refresh-added children.
 */
export function nextFilterProjectGroupIdsAfterDelete(
  selectedIds: readonly string[],
  capturedDeletedIds: ReadonlySet<string>,
  currentDeletedIds: ReadonlySet<string>,
  survivingGroupIds: ReadonlySet<string>
): readonly string[] {
  const clearGroupIds = new Set<string>([...capturedDeletedIds, ...currentDeletedIds])
  return selectedIds.filter((id) => !clearGroupIds.has(id) || survivingGroupIds.has(id))
}

// Why: a group id can exist on several hosts; only the deleted owner's rows may be cascaded away.
export function applyProjectGroupDeleteCascade(
  state: Pick<RepoSlice, 'projectGroups' | 'folderWorkspaces' | 'repos'> &
    Partial<Pick<AppState, 'trustedOrcaHooks'>>,
  groupId: string,
  ownerHostId: ExecutionHostId | null
): Pick<RepoSlice, 'projectGroups' | 'folderWorkspaces' | 'repos' | 'folderWorkspacePathStatuses'> &
  Partial<Pick<AppState, 'trustedOrcaHooks'>> {
  const ownsRowHost = (rowHostId: string): boolean =>
    ownerHostId ? catalogOwnsHost(ownerHostId, rowHostId) : true
  const deletedGroupIds = ownerProjectGroupSubtreeIds(state.projectGroups, groupId, ownerHostId)
  const isDeletedGroup = (group: ProjectGroup): boolean =>
    deletedGroupIds.has(group.id) && ownsRowHost(getRepoExecutionHostId(group))
  const removedTrustKeys = new Set(
    state.projectGroups.filter(isDeletedGroup).map(projectGroupHookTrustKey)
  )
  return {
    ...(state.trustedOrcaHooks
      ? {
          trustedOrcaHooks: Object.fromEntries(
            Object.entries(state.trustedOrcaHooks).filter(([key]) => !removedTrustKeys.has(key))
          )
        }
      : {}),
    projectGroups: state.projectGroups.filter((group) => !isDeletedGroup(group)),
    folderWorkspaces: state.folderWorkspaces.filter(
      (workspace) =>
        !deletedGroupIds.has(workspace.projectGroupId) ||
        // Why: resolve the workspace's host against the pre-delete group list, which still holds its owner row.
        !ownsRowHost(getFolderWorkspaceHostId(workspace, state.projectGroups))
    ),
    repos: state.repos.map((repo) =>
      repo.projectGroupId &&
      deletedGroupIds.has(repo.projectGroupId) &&
      ownsRowHost(getRepoExecutionHostId(repo))
        ? { ...repo, projectGroupId: null }
        : repo
    ),
    folderWorkspacePathStatuses: {}
  }
}
