import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  authorityKey,
  SELF_LOCAL_AUTHORITY
} from '../../../../../../shared/execution-host/host-authority'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type {
  WorkspaceSleepHost,
  WorkspaceSleepTarget
} from '../../../../../../shared/workspace/lifecycle/workspace-sleep'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import { resolveWorktreeOperationRouteResultForHost } from '@/lib/workspace/ownership/worktree-operation-route'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { workspacePublishingHosts } from '@/store/slices/worktrees/teardown/host-twin-purge-scopes'
import { resolveTerminalTeardownOwner } from '@/store/terminals/sleep/terminal-teardown-owner'
import type { AppState } from '@/store/types'

/** One runtime per copy of the workspace; with explicitHostId, only that copy's host. */
function chatHostTargets(
  state: AppState,
  workspaceId: string,
  explicitHostId?: ExecutionHostId
): Map<ExecutionHostId, RuntimeClientTarget> {
  const hosts = explicitHostId ? [explicitHostId] : workspacePublishingHosts(state, workspaceId)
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

function sleepHostOf(target: RuntimeClientTarget): WorkspaceSleepHost {
  return target.kind === 'local'
    ? { kind: 'self' }
    : { kind: 'environment', environmentId: target.environmentId }
}

function terminalHostForExplicitHost(
  state: AppState,
  worktreeId: string,
  hostId: ExecutionHostId
): WorkspaceSleepHost | { refused: string } {
  if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
    const parsed = parseExecutionHostId(hostId)
    if (!parsed) {
      return { refused: 'ambiguous_terminal_owner' }
    }
    return parsed.kind === 'runtime'
      ? { kind: 'environment', environmentId: parsed.environmentId }
      : { kind: 'self' }
  }
  const resolution = resolveWorktreeOperationRouteResultForHost(state, worktreeId, hostId)
  if (resolution.kind === 'resolved') {
    if (resolution.route.runtimeEnvironmentId) {
      return { kind: 'environment', environmentId: resolution.route.runtimeEnvironmentId }
    }
    const parsed = parseExecutionHostId(resolution.route.executionHostId)
    return parsed?.kind === 'local' || parsed?.kind === 'ssh'
      ? { kind: 'self' }
      : { refused: 'ambiguous_terminal_owner' }
  }
  return resolution.kind === 'missing' ? { kind: 'self' } : { refused: 'ambiguous_terminal_owner' }
}

/** Resolve the terminal host and chat host(s); refuse sleep if terminal ownership is unknown. */
export function workspaceSleepTarget(
  state: AppState,
  worktreeId: string,
  explicitHostId?: ExecutionHostId
): WorkspaceSleepTarget | { refused: string } {
  if (explicitHostId) {
    const terminalHost = terminalHostForExplicitHost(state, worktreeId, explicitHostId)
    if ('refused' in terminalHost) {
      return terminalHost
    }
    return {
      worktreeId,
      terminalHost,
      chatHosts: [...chatHostTargets(state, worktreeId, explicitHostId).values()].map(sleepHostOf)
    }
  }
  const ptyIds = (state.tabsByWorktree[worktreeId] ?? []).flatMap(
    (tab) => state.ptyIdsByTabId[tab.id] ?? []
  )
  const owner = resolveTerminalTeardownOwner(resolveTerminalPtyOwner(state, worktreeId), ptyIds)
  if (owner.kind === 'refused') {
    return { refused: owner.reason }
  }
  return {
    worktreeId,
    terminalHost: owner.runtimeEnvironmentId
      ? { kind: 'environment', environmentId: owner.runtimeEnvironmentId }
      : { kind: 'self' },
    chatHosts: [...chatHostTargets(state, worktreeId).values()].map(sleepHostOf)
  }
}
