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
import { worktreePurgePublishers } from '@/store/repos/repo-removal-publisher-index'
import {
  workspaceOtherCopyHosts,
  workspacePublishingHosts
} from '@/store/slices/worktrees/teardown/host-twin-purge-scopes'
import { resolveTerminalTeardownOwner } from '@/store/terminals/sleep/terminal-teardown-owner'
import type { AppState } from '@/store/types'
import type { Worktree } from '#shared/worktree/types'

export type SleepSelection = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>

/** One host's copy of a workspace, as the window lists it. */
type SleepCopy = {
  worktreeId: string
  hostId: ExecutionHostId
  /** Which checkout, when known: a new one at the same path keeps the workspace id. */
  instanceId?: string
  /** A listing row names it, so a later listing without it means it was removed. */
  listed: boolean
}

/** Everything one Sleep stops, read once: the dialog names it, the confirmation returns it, main runs it. */
export type WorkspaceSleepPlan = {
  targets: WorkspaceSleepTarget[]
  /** Workspaces with a copy whose terminals no known host answers for. */
  refusals: { worktreeId: string; refused: string }[]
  copies: SleepCopy[]
  /** The copies of this and every earlier plan of the same Sleep, so a removed one stays known. */
  seen: SleepCopy[]
}

/** Why the fallback: an unstamped row is this app's copy, as the listing and the purge read it. */
function hostOfRow(row: Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'>): ExecutionHostId {
  return (
    row.hostId ??
    (row.runtimeOwnerEnvironmentId
      ? toRuntimeExecutionHostId(row.runtimeOwnerEnvironmentId)
      : LOCAL_EXECUTION_HOST_ID)
  )
}

function instanceOf(
  state: AppState,
  worktreeId: string,
  hostId: ExecutionHostId
): Pick<SleepCopy, 'instanceId'> {
  const row = worktreePurgePublishers(state, worktreeId)
    .rows()
    .find((row) => row.instanceId && hostOfRow(row) === hostId)
  return row ? { instanceId: row.instanceId } : {}
}

/** The planned copies `agreed` does not cover: another host, or a checkout replaced since. */
export function copiesBeyond(
  plan: WorkspaceSleepPlan,
  agreed: readonly Pick<SleepCopy, 'worktreeId' | 'hostId' | 'instanceId'>[]
): SleepCopy[] {
  return plan.copies.filter(
    (copy) =>
      !agreed.some(
        (known) =>
          known.worktreeId === copy.worktreeId &&
          known.hostId === copy.hostId &&
          (!known.instanceId || !copy.instanceId || known.instanceId === copy.instanceId)
      )
  )
}

/** The copies the user picked. */
export function selectedCopies(selections: readonly SleepSelection[]) {
  return selections.map((row) => ({ worktreeId: row.id, hostId: hostOfRow(row) }))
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
  copies: readonly SleepCopy[]
): WorkspaceSleepHost[] | null {
  const own: WorkspaceSleepHost[] = []
  const environments = new Map<string, WorkspaceSleepHost>()
  for (const { hostId, instanceId } of copies) {
    const match = resolveOwner(state, { workspaceId, hostId })
    if (match.kind !== 'resolved') {
      return null
    }
    const { endpoint } = match.owner
    const checkout = instanceId ? { instanceId } : {}
    if (endpoint.kind === 'environment') {
      const { environmentId } = endpoint
      environments.set(environmentId, { kind: 'environment', environmentId, ...checkout })
    } else {
      own.push({
        kind: 'self',
        // The only copy here needs no name when it is this computer's own disk.
        ...(hostId === LOCAL_EXECUTION_HOST_ID ? {} : { hostId }),
        ...checkout
      })
    }
  }
  // Beside another copy here, this computer's own disk must be named too.
  const named = own.map((host): WorkspaceSleepHost =>
    own.length > 1 && host.kind === 'self' ? { hostId: LOCAL_EXECUTION_HOST_ID, ...host } : host
  )
  return [...named, ...environments.values()]
}

/** Same-id copies share one entry: sleeping one sleeps the whole workspace. `confirmed`: the plan
 *  the user agreed to, so a copy it saw listed that is gone from the listing now was removed. */
export function planWorkspaceSleep(
  state: AppState,
  selections: readonly SleepSelection[],
  confirmed?: WorkspaceSleepPlan
): WorkspaceSleepPlan {
  const selectedHosts = new Map<string, Set<ExecutionHostId>>()
  for (const { worktreeId, hostId } of selectedCopies(selections)) {
    selectedHosts.set(worktreeId, (selectedHosts.get(worktreeId) ?? new Set()).add(hostId))
  }
  const plan: WorkspaceSleepPlan = { targets: [], refusals: [], copies: [], seen: [] }
  for (const [worktreeId, selected] of selectedHosts) {
    const seen = confirmed?.seen.filter((copy) => copy.worktreeId === worktreeId) ?? []
    const listed = new Set(workspacePublishingHosts(state, worktreeId))
    // Why only beside a listed copy: a host that lists nothing at all may just be unreachable.
    const removed = (host: ExecutionHostId): boolean =>
      listed.size > 0 &&
      !listed.has(host) &&
      seen.some((copy) => copy.hostId === host && copy.listed)
    const hosts = [
      ...[...selected].filter((host) => !removed(host)),
      ...workspaceOtherCopyHosts(state, worktreeId, selected).sort()
    ]
    const copies = hosts.map((hostId): SleepCopy => ({
      worktreeId,
      hostId,
      listed: listed.has(hostId),
      ...instanceOf(state, worktreeId, hostId)
    }))
    const hadTwins = new Set(seen.map(({ hostId }) => hostId)).size > 1
    const target = workspaceSleepTarget(state, worktreeId, copies, hadTwins)
    if ('refused' in target) {
      plan.refusals.push({ worktreeId, refused: target.refused })
    } else {
      plan.targets.push(target)
    }
    plan.copies.push(...copies)
    plan.seen.push(...seen, ...copies)
  }
  return plan
}

/**
 * Resolve the terminal host and every chat host of these copies; refuse sleep if terminal ownership
 * is unknown. `'this-computer'`: the caller names this computer as the owner (a project move pauses
 * only its local rows), so a same-id twin on another host neither refuses the sleep nor is slept.
 * `byCopy`: the copies' own hosts answer even when one is left, not the workspace's active owner.
 */
export function workspaceSleepTarget(
  state: AppState,
  worktreeId: string,
  copies: readonly SleepCopy[] | 'this-computer',
  byCopy = false
): WorkspaceSleepTarget | { refused: string } {
  const local = copies === 'this-computer'
  // A local-owned sleep always reaches this computer's chats, whatever row the window lists.
  const chatHosts: WorkspaceSleepHost[] = local
    ? [{ kind: 'self' }]
    : [
        ...chatHostTargets(
          state,
          worktreeId,
          copies.map(({ hostId }) => hostId)
        ).values()
      ].map(sleepHostOf)
  if (!local && (byCopy || copies.length > 1)) {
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
