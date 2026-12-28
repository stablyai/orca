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
import { workspaceOtherCopyHosts } from '@/store/slices/worktrees/teardown/host-twin-purge-scopes'
import { resolveTerminalTeardownOwner } from '@/store/terminals/sleep/terminal-teardown-owner'
import type { AppState } from '@/store/types'
import type { Worktree } from '#shared/worktree/types'

export type SleepSelection = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>

/** Everything one Sleep stops, read once: the dialog names it, the confirmation returns it, main runs it. */
export type WorkspaceSleepPlan = {
  targets: WorkspaceSleepTarget[]
  /** Workspaces with a copy whose terminals no known host answers for. */
  refusals: { worktreeId: string; refused: string }[]
  /** The hosts of the copies the user did not select; the dialog must name each. */
  alsoSlept: ExecutionHostId[]
}

/** One runtime per copy of the workspace. */
function chatHostTargets(
  state: AppState,
  workspaceId: string,
  hosts: readonly ExecutionHostId[]
): Map<ExecutionHostId, RuntimeClientTarget> {
  const targets = new Map<ExecutionHostId, RuntimeClientTarget>()
  for (const hostId of hosts) {
    const match = resolveOwner(state, { workspaceId, hostId })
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
  const localOnly = own.length === 1 && hosts.includes(LOCAL_EXECUTION_HOST_ID)
  return localOnly ? [{ kind: 'self' }, ...environments] : [...own, ...environments]
}

/** Same-id copies share one entry: sleeping one sleeps the whole workspace. */
export function planWorkspaceSleep(
  state: AppState,
  selections: readonly SleepSelection[]
): WorkspaceSleepPlan {
  const selectedHosts = new Map<string, Set<ExecutionHostId>>()
  for (const { id, hostId, runtimeOwnerEnvironmentId: environmentId } of selections) {
    // Why: an unstamped row is this app's copy, as the listing and the purge read it.
    const host =
      hostId ?? (environmentId ? toRuntimeExecutionHostId(environmentId) : LOCAL_EXECUTION_HOST_ID)
    selectedHosts.set(id, (selectedHosts.get(id) ?? new Set()).add(host))
  }
  const plan: WorkspaceSleepPlan = { targets: [], refusals: [], alsoSlept: [] }
  const alsoSlept = new Set<ExecutionHostId>()
  for (const [worktreeId, selected] of selectedHosts) {
    // Sorted, so a reordered listing does not read as a changed plan.
    const others = workspaceOtherCopyHosts(state, worktreeId, selected).sort()
    others.forEach((host) => alsoSlept.add(host))
    const target = workspaceSleepTarget(state, worktreeId, [...selected, ...others])
    if ('refused' in target) {
      plan.refusals.push({ worktreeId, refused: target.refused })
    } else {
      plan.targets.push(target)
    }
  }
  plan.alsoSlept = [...alsoSlept].sort()
  return plan
}

/**
 * Resolve the terminal host and every chat host of these copies; refuse sleep if terminal ownership
 * is unknown. `'this-computer'`: the caller names this computer as the owner (a project move pauses
 * only its local rows), so a same-id twin on another host neither refuses the sleep nor is slept.
 */
export function workspaceSleepTarget(
  state: AppState,
  worktreeId: string,
  copies: readonly ExecutionHostId[] | 'this-computer'
): WorkspaceSleepTarget | { refused: string } {
  const local = copies === 'this-computer'
  // A local-owned sleep always reaches this computer's chats, whatever row the window lists.
  const chatHosts: WorkspaceSleepHost[] = local
    ? [{ kind: 'self' }]
    : [...chatHostTargets(state, worktreeId, copies).values()].map(sleepHostOf)
  if (!local && copies.length > 1) {
    // Sleeping one copy sleeps them all, so no single terminal owner can answer for the rest.
    const [terminalHost, ...twinTerminalHosts] = copyTerminalHosts(state, worktreeId, copies) ?? []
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
