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

function sleepHostOf(target: RuntimeClientTarget): WorkspaceSleepHost {
  return target.kind === 'local'
    ? { kind: 'self' }
    : { kind: 'environment', environmentId: target.environmentId }
}

function chatHostsOf(state: AppState, worktreeId: string): WorkspaceSleepHost[] {
  return [...chatHostTargets(state, worktreeId).values()].map(sleepHostOf)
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
  return {
    worktreeId,
    terminalHost: owner.runtimeEnvironmentId
      ? { kind: 'environment', environmentId: owner.runtimeEnvironmentId }
      : { kind: 'self' },
    // A local-owned sleep always reaches this computer's chats, whatever row the window lists.
    chatHosts: local ? [{ kind: 'self' }] : chatHostsOf(state, worktreeId)
  }
}

/** Who stops each copy's terminals, in order; a copy whose host is contested has none. */
function terminalHostsOf(state: AppState, copies: readonly SleepCopy[]): WorkspaceSleepHost[] {
  const hosts = new Map<string, WorkspaceSleepHost>()
  for (const { worktreeId, hostId, instanceId } of copies) {
    const match = resolveOwner(state, { workspaceId: worktreeId, hostId })
    if (match.kind === 'resolved') {
      const { endpoint } = match.owner
      const checkout = instanceId ? { instanceId } : {}
      hosts.set(
        endpoint.kind === 'environment' ? endpoint.environmentId : hostId,
        endpoint.kind === 'environment'
          ? { kind: 'environment', environmentId: endpoint.environmentId, ...checkout }
          : { kind: 'self', hostId, ...checkout }
      )
    }
  }
  const all = [...hosts.values()]
  // This computer needs to be told which copy only when it holds several.
  return all.filter(({ kind }) => kind === 'self').length > 1
    ? all
    : all.map((host) => {
        if (host.kind === 'environment') {
          return host
        }
        const { hostId: _only, ...self } = host
        return self
      })
}

function isSameSleepHost(a: WorkspaceSleepHost, b: WorkspaceSleepHost): boolean {
  return a.kind === 'environment'
    ? b.kind === 'environment' && a.environmentId === b.environmentId
    : b.kind === 'self'
}

/** Same-id copies share one entry: sleeping one sleeps the whole workspace. `agreed`: every copy the
 *  user picked or confirmed, the latest known checkout first. */
export function planWorkspaceSleep(
  state: AppState,
  agreed: readonly SleepCopy[]
): WorkspaceSleepPlan {
  const plan: WorkspaceSleepPlan = { targets: [], refusals: [], copies: [] }
  for (const [worktreeId, known] of Map.groupBy(agreed, (copy) => copy.worktreeId)) {
    const listed = new Set(workspacePublishingHosts(state, worktreeId))
    const knownHosts = new Set(known.map(({ hostId }) => hostId))
    const copies = [
      ...knownHosts,
      // A host the window cannot route to is not asked, so it must not be promised either.
      ...workspaceSurvivingHosts(state, worktreeId, knownHosts)
        .filter(
          (hostId) => resolveOwner(state, { workspaceId: worktreeId, hostId }).kind === 'resolved'
        )
        .sort()
    ]
      // Only what a host lists: a removed copy is gone, and an open file or page is none.
      .filter((hostId) => listed.has(hostId))
      .map((hostId): SleepCopy => ({
        worktreeId,
        hostId,
        ...known.find((copy) => copy.hostId === hostId),
        ...instanceOf(state, worktreeId, hostId)
      }))
    plan.copies.push(...copies)
    if (copies.length === 0) {
      continue
    }
    const target = workspaceSleepTarget(state, worktreeId)
    const hosts = terminalHostsOf(state, copies)
    const gone = terminalHostsOf(
      state,
      known.filter(({ hostId }) => !listed.has(hostId))
    )
    // The copy whose terminals this window holds leads; where nothing tells which, the picked one.
    const owner = 'refused' in target ? null : target.terminalHost
    const terminalHost =
      owner && !gone.some((host) => isSameSleepHost(host, owner))
        ? (hosts.find((host) => isSameSleepHost(host, owner)) ?? owner)
        : hosts[0]
    if (!terminalHost) {
      plan.refusals.push({ worktreeId, refused: 'ambiguous_terminal_owner' })
      continue
    }
    const twinTerminalHosts = hosts.filter((host) => host !== terminalHost)
    plan.targets.push({
      worktreeId,
      terminalHost,
      ...(twinTerminalHosts.length > 0 ? { twinTerminalHosts } : {}),
      chatHosts: chatHostsOf(state, worktreeId)
    })
  }
  return plan
}
