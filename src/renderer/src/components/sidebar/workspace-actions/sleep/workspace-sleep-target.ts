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
import {
  workspacePublishingHosts,
  workspaceSurvivingHosts
} from '@/store/slices/worktrees/teardown/host-twin-purge-scopes'
import { resolveTerminalTeardownOwner } from '@/store/terminals/sleep/terminal-teardown-owner'
import type { AppState } from '@/store/types'

/** Every host whose rows or folder surfaces hold this workspace. */
function workspaceHosts(state: AppState, workspaceId: string): ExecutionHostId[] {
  const listed = workspacePublishingHosts(state, workspaceId)
  return listed.length > 0
    ? [...listed, ...workspaceSurvivingHosts(state, workspaceId, new Set(listed))]
    : listed
}

/** The hosts with a copy of their own, by the rule that names them in the Sleep dialog. */
function workspaceCopyHosts(
  state: AppState,
  workspaceId: string,
  hosts: readonly ExecutionHostId[]
): ExecutionHostId[] {
  return hosts.filter((host) => {
    const others = new Set(hosts.filter((other) => other !== host))
    return workspaceSurvivingHosts(state, workspaceId, others).includes(host)
  })
}

/** One runtime per copy of the workspace; with no listing row, the workspace's route. */
function chatHostTargets(
  state: AppState,
  workspaceId: string,
  hosts: readonly ExecutionHostId[]
): Map<ExecutionHostId, RuntimeClientTarget> {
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

/** Who stops each copy's terminals, this computer first; null when a copy's host is contested. */
function copyTerminalHosts(
  state: AppState,
  workspaceId: string,
  hosts: readonly ExecutionHostId[]
): WorkspaceSleepHost[] | null {
  const own: WorkspaceSleepHost[] = []
  const environmentIds = new Set<string>()
  for (const hostId of hosts) {
    const match = resolveOwner(state, { workspaceId, hostId })
    if (match.kind !== 'resolved') {
      return null
    }
    const { endpoint } = match.owner
    if (endpoint.kind === 'environment') {
      environmentIds.add(endpoint.environmentId)
    } else {
      own.push({ kind: 'self', hostId })
    }
  }
  const environments = [...environmentIds].map((environmentId): WorkspaceSleepHost => ({
    kind: 'environment',
    environmentId
  }))
  return own.length === 1 ? [{ kind: 'self' }, ...environments] : [...own, ...environments]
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
  const local = options.host === 'local'
  const hosts = local ? [] : workspaceHosts(state, worktreeId)
  // A local-owned sleep always reaches this computer's chats, whatever row the window lists.
  const chatHosts: WorkspaceSleepHost[] = local
    ? [{ kind: 'self' }]
    : [...chatHostTargets(state, worktreeId, hosts).values()].map(sleepHostOf)
  const copyHosts = workspaceCopyHosts(state, worktreeId, hosts)
  if (copyHosts.length > 1) {
    // Sleeping one copy sleeps them all, so no single terminal owner can answer for the rest.
    const [terminalHost, ...twinTerminalHosts] =
      copyTerminalHosts(state, worktreeId, copyHosts) ?? []
    return terminalHost
      ? { worktreeId, terminalHost, twinTerminalHosts, chatHosts }
      : { refused: 'ambiguous_terminal_owner' }
  }
  const ptyIds = (state.tabsByWorktree[worktreeId] ?? []).flatMap(
    (tab) => state.ptyIdsByTabId[tab.id] ?? []
  )
  const owner = resolveTerminalTeardownOwner(
    local ? { kind: 'non-runtime' } : resolveTerminalPtyOwner(state, worktreeId),
    ptyIds
  )
  if (owner.kind === 'refused') {
    return { refused: owner.reason }
  }
  return {
    worktreeId,
    terminalHost: owner.runtimeEnvironmentId
      ? { kind: 'environment', environmentId: owner.runtimeEnvironmentId }
      : { kind: 'self' },
    chatHosts
  }
}
