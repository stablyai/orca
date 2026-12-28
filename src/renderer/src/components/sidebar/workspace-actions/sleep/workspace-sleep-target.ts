import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  authorityKey,
  SELF_LOCAL_AUTHORITY
} from '../../../../../../shared/execution-host/host-authority'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WorkspaceSleepHost,
  WorkspaceSleepTarget
} from '../../../../../../shared/workspace/lifecycle/workspace-sleep'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { workspacePublishingHosts } from '@/store/slices/worktrees/teardown/host-twin-purge-scopes'
import { resolveTerminalTeardownOwner } from '@/store/terminals/sleep/terminal-teardown-owner'
import type { AppState } from '@/store/types'

/** One runtime per copy of the workspace; with no listing row, the workspace's route. */
function chatHostTargets(
  state: AppState,
  workspaceId: string
): Map<ExecutionHostId, RuntimeClientTarget> {
  const hosts = workspacePublishingHosts(state, workspaceId)
  const targets = new Map<ExecutionHostId, RuntimeClientTarget>()
  for (const hostId of hosts.length > 0 ? hosts : [undefined]) {
    const match = resolveOwner(state, hostId ? { workspaceId, hostId } : { workspaceId })
    const owner =
      match.kind === 'resolved'
        ? match.owner
        : match.kind === 'missing'
          ? SELF_LOCAL_AUTHORITY
          : null
    // Why null for a directly dialed SSH place: no native chat host runs there.
    const target = owner ? runtimeRpcTargetForAuthorityKey(authorityKey(owner)) : null
    if (target) {
      const key =
        target.kind === 'local'
          ? LOCAL_EXECUTION_HOST_ID
          : toRuntimeExecutionHostId(target.environmentId)
      targets.set(key, target)
    }
  }
  return targets
}

function isOnlyOnPairedServer(state: AppState, workspaceId: string): boolean {
  const [hostId, ...others] = workspacePublishingHosts(state, workspaceId)
  if (!hostId || others.length > 0) {
    return false
  }
  const match = resolveOwner(state, { workspaceId, hostId })
  return (
    match.kind === 'resolved' &&
    match.owner.endpoint.kind === 'environment' &&
    match.owner.at === LOCAL_EXECUTION_HOST_ID
  )
}

function sleepHostOf(target: RuntimeClientTarget): WorkspaceSleepHost {
  return target.kind === 'local'
    ? { kind: 'self' }
    : { kind: 'environment', environmentId: target.environmentId }
}

/**
 * Resolve the terminal host and every chat host; refuse sleep if terminal ownership is unknown.
 * `host: 'local'`: the caller names this computer as the owner (a project move pauses only its
 * local rows), so a same-id twin on another host neither refuses the sleep nor is slept.
 */
export function workspaceSleepTarget(
  state: AppState,
  worktreeId: string,
  options: { host?: 'local' } = {}
): WorkspaceSleepTarget | { refused: string } {
  const ptyIds = (state.tabsByWorktree[worktreeId] ?? []).flatMap(
    (tab) => state.ptyIdsByTabId[tab.id] ?? []
  )
  const local = options.host === 'local'
  const owner = resolveTerminalTeardownOwner(
    local ? { kind: 'non-runtime' } : resolveTerminalPtyOwner(state, worktreeId),
    ptyIds
  )
  if (owner.kind === 'refused') {
    return { refused: owner.reason }
  }
  // A local-owned sleep always reaches this computer's chats, whatever row the window lists.
  const chatHosts: WorkspaceSleepHost[] = local
    ? [{ kind: 'self' }]
    : [...chatHostTargets(state, worktreeId).values()].map(sleepHostOf)
  return {
    worktreeId,
    terminalHost: owner.runtimeEnvironmentId
      ? { kind: 'environment', environmentId: owner.runtimeEnvironmentId }
      : { kind: 'self' },
    onlyOnPairedServer: isOnlyOnPairedServer(state, worktreeId),
    chatHosts
  }
}
