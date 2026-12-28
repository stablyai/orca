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
import { namedHostForOwnerRef, resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { worktreePurgePublishers } from '@/store/repos/repo-removal-publisher-index'
import {
  workspacePublishingHosts,
  workspaceSurvivingHosts
} from '@/store/slices/worktrees/teardown/host-twin-purge-scopes'
import { resolveTerminalTeardownOwner } from '@/store/terminals/sleep/terminal-teardown-owner'
import type { AppState } from '@/store/types'
import type { Worktree } from '#shared/worktree/types'

/** The row as the user picked it, so a later listing shows what changed since. */
export type SleepSelection = Pick<
  Worktree,
  'id' | 'hostId' | 'runtimeOwnerEnvironmentId' | 'instanceId'
>

/** One host's copy of a workspace, as the window lists it. */
export type SleepCopy = {
  worktreeId: string
  hostId: ExecutionHostId
  /** Which checkout, when known: a new one at the same path keeps the workspace id. */
  instanceId?: string
}

/** Everything one Sleep stops, read once: the dialog names it, the confirmation returns it, main runs it. */
export type WorkspaceSleepPlan = {
  targets: WorkspaceSleepTarget[]
  /** Workspaces with a copy whose terminals no known host answers for. */
  refusals: { worktreeId: string; refused: string }[]
  copies: SleepCopy[]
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
export function copiesBeyond(plan: WorkspaceSleepPlan, agreed: readonly SleepCopy[]): SleepCopy[] {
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
export function selectedCopies(selections: readonly SleepSelection[]): SleepCopy[] {
  return selections.map((row) => ({
    worktreeId: row.id,
    hostId: hostOfRow(row),
    ...(row.instanceId ? { instanceId: row.instanceId } : {})
  }))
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

/** Who stops each copy's terminals, in order; null when a copy's host is contested. */
function copyTerminalHosts(
  state: AppState,
  workspaceId: string,
  copies: readonly SleepCopy[]
): WorkspaceSleepHost[] | null {
  const hosts = new Map<string, WorkspaceSleepHost>()
  for (const { hostId, instanceId } of copies) {
    const match = resolveOwner(state, { workspaceId, hostId })
    if (match.kind !== 'resolved') {
      return null
    }
    const { endpoint } = match.owner
    const checkout = instanceId ? { instanceId } : {}
    if (endpoint.kind === 'environment') {
      const { environmentId } = endpoint
      hosts.set(environmentId, { kind: 'environment', environmentId, ...checkout })
    } else {
      hosts.set(hostId, {
        kind: 'self',
        ...(hostId === LOCAL_EXECUTION_HOST_ID ? {} : { hostId }),
        ...checkout
      })
    }
  }
  // This computer's own disk needs a name only beside another copy here.
  const named = [...hosts.values()].filter(({ kind }) => kind === 'self').length > 1
  return [...hosts.values()].map((host) =>
    named && host.kind === 'self' ? { hostId: LOCAL_EXECUTION_HOST_ID, ...host } : host
  )
}

/** Same-id copies share one entry: sleeping one sleeps the whole workspace. */
export function planWorkspaceSleep(
  state: AppState,
  selected: readonly SleepCopy[],
  asked = false
): WorkspaceSleepPlan {
  const plan: WorkspaceSleepPlan = { targets: [], refusals: [], copies: [] }
  for (const [worktreeId, rows] of Map.groupBy(selected, (copy) => copy.worktreeId)) {
    const picked = new Set(rows.map(({ hostId }) => hostId))
    const listed = new Set(workspacePublishingHosts(state, worktreeId))
    const hosts = [
      // A picked row was listed, so it was removed if only other copies are listed now. A listing
      // that names no copy at all proves nothing: its host may just be unreachable.
      ...[...picked].filter((host) => listed.size === 0 || listed.has(host)),
      // Only what a host lists: an open file or page is no copy. A host the window cannot route to
      // is not asked, so it must not be promised either.
      ...workspaceSurvivingHosts(state, worktreeId, picked)
        .filter(
          (hostId) =>
            listed.has(hostId) &&
            resolveOwner(state, { workspaceId: worktreeId, hostId }).kind === 'resolved'
        )
        .sort()
    ]
    const copies = hosts.map((hostId): SleepCopy => ({
      worktreeId,
      hostId,
      ...instanceOf(state, worktreeId, hostId)
    }))
    const target = workspaceSleepTarget(state, worktreeId, copies, asked || picked.size > 1)
    if ('refused' in target) {
      plan.refusals.push({ worktreeId, refused: target.refused })
    } else {
      plan.targets.push(target)
    }
    plan.copies.push(...copies)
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
    // The open copy leads: it sleeps as if it were alone, whatever the others answer.
    const openHost = namedHostForOwnerRef(state, { workspaceId: worktreeId })
    const open = copies.filter(({ hostId }) => hostId === openHost)
    const ordered = [...open, ...copies.filter((copy) => !open.includes(copy))]
    const [terminalHost, ...twinTerminalHosts] = copyTerminalHosts(state, worktreeId, ordered) ?? []
    return terminalHost
      ? {
          worktreeId,
          terminalHost,
          twinTerminalHosts,
          ...(state.activeWorktreeId === worktreeId ? {} : { noCopyOpen: true }),
          chatHosts
        }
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
