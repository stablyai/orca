import type { AppState } from '@/store/types'
import {
  findIndexedWorktreeOwner,
  findIndexedWorktreeOwnerForHost,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  resolveIndexedRepoOwner,
  resolveQualifiedIndexedRepoOwnerForHost
} from '@/lib/workspace/ownership/repo-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  canonicalExecutionHostId,
  getSshTargetIdForExecutionHost,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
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
}
type Req = Pick<
  NotificationDispatchRequest,
  'worktreeId' | 'executionHost' | 'workspaceExecutionHostId'
>

export function resolveMutedNotificationProjectKey(state: State, req: Req): string | undefined {
  if (!state.settings?.notifications?.mutedNotificationProjectKeys.length || !req.worktreeId) {
    return undefined
  }
  const rtHost = canonicalExecutionHostId(req.executionHost)
  const physHost = canonicalExecutionHostId(req.workspaceExecutionHostId)
  const scope = parseWorkspaceKey(req.worktreeId)
  if (scope?.type === 'folder') {
    const hostId = rtHost ?? physHost
    const ssh =
      rtHost && physHost?.startsWith('ssh:') ? getSshTargetIdForExecutionHost(physHost) : undefined
    const res = hostId
      ? resolveQualifiedIndexedRepoOwnerForHost(state.repos, scope.folderWorkspaceId, hostId, ssh)
      : resolveIndexedRepoOwner(state.repos, scope.folderWorkspaceId)
    return res.kind === 'resolved' && res.owner.kind === 'folder'
      ? toNotificationProjectKey(res.owner)
      : undefined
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
