import type { AppState } from '@/store/types'
import {
  findIndexedFolderWorkspaceOwner,
  findIndexedWorktreeOwner,
  findIndexedWorktreeOwnerForHost,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  resolveIndexedRepoOwner,
  resolveQualifiedIndexedRepoOwnerForHost
} from '@/lib/workspace/ownership/repo-owner-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  getSshTargetIdForExecutionHost,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../shared/folder-workspaces/folder-workspace-host-id'
import { getProjectIdentityKey } from '../../../shared/project/host-setup/project-host-setup-projection'
import {
  toNotificationProjectKey,
  toNotificationProjectKeyForParts,
  type NotificationDispatchRequest
} from '../../../shared/notifications/notification-settings-types'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'

type State = Pick<AppState, 'settings' | 'repos'> & {
  worktreesByRepo: Parameters<typeof findIndexedWorktreeOwner>[0]
  folderWorkspaces?: AppState['folderWorkspaces']
  projectGroups?: AppState['projectGroups']
}
type Req = Pick<
  NotificationDispatchRequest,
  'worktreeId' | 'executionHost' | 'workspaceExecutionHostId'
>

function resolveFolderProjectKey(
  state: State,
  folderWorkspaceId: string,
  rtHost: ExecutionHostId | null,
  physHost: ExecutionHostId | null
): string | undefined {
  const hostId = rtHost ?? physHost
  const nestedSsh =
    rtHost && physHost?.startsWith('ssh:') ? getSshTargetIdForExecutionHost(physHost) : undefined
  const folders = selectFolderWorkspaces(state)
  const folder = folders
    ? findIndexedFolderWorkspaceOwner(folders, folderWorkspaceId, hostId ?? undefined)
    : null
  if (folder) {
    const folderHost =
      hostId ??
      canonicalExecutionHostId(getFolderWorkspaceHostId(folder, state.projectGroups ?? []))
    const expectedSsh =
      nestedSsh ??
      (folder.executionHostId?.startsWith('runtime:')
        ? folder.connectionId?.trim() || null
        : undefined)
    const onHost = (repo: State['repos'][number]): boolean =>
      (!folderHost || canonicalExecutionHostId(getRepoExecutionHostId(repo)) === folderHost) &&
      (expectedSsh === undefined || (repo.connectionId?.trim() || null) === expectedSsh)
    if (folder.projectId) {
      const matches = state.repos.filter(
        (repo) =>
          onHost(repo) &&
          (repo.id === folder.projectId || getProjectIdentityKey(repo) === folder.projectId)
      )
      return matches.length === 1 ? toNotificationProjectKey(matches[0]) : undefined
    }
    const pathMatches = state.repos.filter(
      (repo) => repo.kind === 'folder' && onHost(repo) && repo.path === folder.folderPath
    )
    return pathMatches.length === 1 ? toNotificationProjectKey(pathMatches[0]) : undefined
  }
  const res = hostId
    ? resolveQualifiedIndexedRepoOwnerForHost(state.repos, folderWorkspaceId, hostId, nestedSsh)
    : resolveIndexedRepoOwner(state.repos, folderWorkspaceId)
  return res.kind === 'resolved' && res.owner.kind === 'folder'
    ? toNotificationProjectKey(res.owner)
    : undefined
}

export function resolveMutedNotificationProjectKey(state: State, req: Req): string | undefined {
  if (!state.settings?.notifications?.mutedNotificationProjectKeys.length || !req.worktreeId) {
    return undefined
  }
  const rtHost = canonicalExecutionHostId(req.executionHost)
  const physHost = canonicalExecutionHostId(req.workspaceExecutionHostId)
  const scope = parseWorkspaceKey(req.worktreeId)
  if (scope?.type === 'folder') {
    return resolveFolderProjectKey(state, scope.folderWorkspaceId, rtHost, physHost)
  }

  const id = normalizeWorkspaceSessionKeyToWorkspaceId(req.worktreeId)
  const byRepo = selectWorktreesByRepo(state)
  const uniqueRuntime = (host?: typeof physHost) => {
    const rows = findIndexedWorktrees(byRepo, id, host ?? undefined).filter(
      (r) =>
        r.runtimeOwnerEnvironmentId &&
        canonicalExecutionHostId(toRuntimeExecutionHostId(r.runtimeOwnerEnvironmentId)) === rtHost
    )
    return rows.length === 1 ? rows[0] : null
  }
  const wt =
    rtHost && physHost?.startsWith('ssh:')
      ? uniqueRuntime(physHost)
      : rtHost
        ? (findIndexedWorktreeOwnerForHost(byRepo, id, rtHost) ?? uniqueRuntime())
        : physHost
          ? findIndexedWorktreeOwnerForHost(byRepo, id, physHost)
          : findIndexedWorktreeOwner(byRepo, id)
  if (!wt) {
    return undefined
  }
  if (wt.runtimeOwnerEnvironmentId) {
    return toNotificationProjectKeyForParts(
      wt.repoId,
      toRuntimeExecutionHostId(wt.runtimeOwnerEnvironmentId),
      getSshTargetIdForExecutionHost(wt.hostId)
    )
  }
  if (!wt.hostId) {
    const repo = resolveIndexedRepoOwner(state.repos, wt.repoId)
    return repo.kind === 'resolved'
      ? toNotificationProjectKey(repo.owner)
      : repo.kind === 'ambiguous'
        ? undefined
        : toNotificationProjectKeyForParts(wt.repoId, LOCAL_EXECUTION_HOST_ID)
  }
  return toNotificationProjectKeyForParts(wt.repoId, wt.hostId)
}
