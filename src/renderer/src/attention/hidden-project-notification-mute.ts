import type { AppState } from '@/store/types'
import {
  findIndexedWorktreeOwner,
  findIndexedWorktreeOwnerForHost,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { findIndexedReviewRepository } from '@/lib/workspace/ownership/repository-owner-index'
import {
  getSettingsFocusedExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import {
  indexHiddenProjects,
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds
} from '../../../shared/project/catalog/hidden-projects'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'

type ProjectNotificationState = Pick<
  AppState,
  'settings' | 'persistedUIReady' | 'repos' | 'filterRepoIds'
> & { worktreesByRepo: Parameters<typeof findIndexedWorktreeOwner>[0] }

export function shouldMuteHiddenProjectNotification(
  state: ProjectNotificationState,
  request: Pick<
    NotificationDispatchRequest,
    'worktreeId' | 'executionHost' | 'workspaceExecutionHostId'
  >
): boolean {
  if (
    state.settings?.notifications?.muteHiddenProjects !== true ||
    !state.persistedUIReady ||
    !request.worktreeId
  ) {
    return false
  }

  const workspaceId = normalizeWorkspaceSessionKeyToWorkspaceId(request.worktreeId)
  const hostId = request.executionHost ?? request.workspaceExecutionHostId
  const physicalHost = request.workspaceExecutionHostId
  const worktree =
    request.executionHost && physicalHost?.startsWith('ssh:')
      ? findIndexedWorktrees(state.worktreesByRepo, workspaceId, physicalHost).find(
          (row) =>
            row.runtimeOwnerEnvironmentId &&
            toRuntimeExecutionHostId(row.runtimeOwnerEnvironmentId) === request.executionHost
        )
      : hostId
        ? findIndexedWorktreeOwnerForHost(state.worktreesByRepo, workspaceId, hostId)
        : findIndexedWorktreeOwner(state.worktreesByRepo, workspaceId)
  if (!worktree) {
    return false
  }

  const hiddenProjects = indexHiddenProjects(
    state.repos,
    getSettingsFocusedExecutionHostId(state.settings)
  )
  const hidden =
    worktree.runtimeOwnerEnvironmentId && worktree.hostId?.startsWith('ssh:')
      ? isRepoHiddenFromProjects(
          findIndexedReviewRepository(
            state.repos,
            worktree.repoId,
            toRuntimeExecutionHostId(worktree.runtimeOwnerEnvironmentId),
            worktree.hostId
          )
        )
      : hiddenProjects.isRowHidden(worktree)
  const filterRepoIds = withoutHiddenFilterRepoIds(state.filterRepoIds, hiddenProjects)
  return hidden || (filterRepoIds.length > 0 && !filterRepoIds.includes(worktree.repoId))
}
