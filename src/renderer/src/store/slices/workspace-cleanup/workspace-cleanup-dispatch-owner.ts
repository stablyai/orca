import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import {
  findIndexedWorktrees,
  findIndexedDetectedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  canonicalExecutionHostId,
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import type { AppState } from '../../types'
import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

type DispatchPane = {
  worktreeId: string
  owners: ReadonlySet<ExecutionHostId>
  tabId: string
  tabHost: ExecutionHostId | null | undefined
  ptyId: string
  producer: ExecutionHostId
  server: ExecutionHostId
  connectionId: string | null | undefined
}

// Each named checkout needs its own stop consent. Unidentified workers stay a hard refusal.
type DispatchOwner = { hosts: ReadonlySet<ExecutionHostId>; unresolved?: true }

const canonicalOrRaw = (id: ExecutionHostId): ExecutionHostId => canonicalExecutionHostId(id) ?? id

const isSshHost = (id: string): boolean => parseExecutionHostId(id)?.kind === 'ssh'

const worktreeRows = (state: AppState, worktreeId: string) => [
  ...findIndexedWorktrees(selectWorktreesByRepo(state), worktreeId),
  ...findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId)
]

function ownsPtyHost({ owners, server }: DispatchPane, ptyHost: ExecutionHostId): boolean {
  return [...owners].some(
    (id) => (id === LOCAL_EXECUTION_HOST_ID ? server : canonicalExecutionHostId(id)) === ptyHost
  )
}

function ownsServer({ owners, server }: DispatchPane): boolean {
  return (
    owners.has(server) ||
    (server !== LOCAL_EXECUTION_HOST_ID &&
      [...owners].some((id) => canonicalExecutionHostId(id) === server))
  )
}

/** The host the tab names, or every host its conflicting stamps name once the PTY cannot settle them. */
function hostsNamedByTab(
  state: AppState,
  { worktreeId, tabId, tabHost, producer }: DispatchPane,
  ptyHost: ReturnType<typeof getPtyExecutionHost>
): Set<ExecutionHostId> {
  if (tabHost) {
    return new Set([canonicalOrRaw(tabHost)])
  }
  const named = new Set<ExecutionHostId>()
  if (tabHost !== null || ptyHost === producer) {
    return named
  }
  // Conflicting stamps are collapsed to null by the activity index.
  for (const stamp of state.unifiedTabsByWorktree[worktreeId] ?? []) {
    if (
      stamp.executionHostId &&
      ((stamp.contentType === 'terminal' && stamp.entityId === tabId) ||
        (stamp.contentType === 'agent-session' && stamp.id === tabId))
    ) {
      named.add(canonicalOrRaw(stamp.executionHostId))
    }
  }
  return named
}

/** Whether every catalog row of the worktree is an SSH checkout among `possible` reached through that server. */
function isSshCheckoutOfServer(
  state: AppState,
  worktreeId: string,
  environmentId: string,
  possible: ReadonlySet<ExecutionHostId>
): boolean {
  const rows = worktreeRows(state, worktreeId)
  return (
    rows.length > 0 &&
    rows.every(({ hostId, runtimeOwnerEnvironmentId }) => {
      const host = parseExecutionHostId(hostId)
      return (
        host?.kind === 'ssh' &&
        possible.has(canonicalOrRaw(host.id)) &&
        runtimeOwnerEnvironmentId?.trim() === environmentId
      )
    })
  )
}

/** A PTY ID that names no usable host is resolved only when its worktree leaves one server that could run it. */
function resolveForeignPtyOwner(
  state: AppState,
  { worktreeId, owners, ptyId, producer, server }: DispatchPane,
  named: ReadonlySet<ExecutionHostId>
): DispatchOwner {
  // Focus can hide a twin from the terminal router, including a server's own checkout beside SSH.
  const possible = new Set([
    ...named,
    ...[...owners].map((id) => (id === LOCAL_EXECUTION_HOST_ID ? server : canonicalOrRaw(id)))
  ])
  const unresolved: DispatchOwner = { hosts: possible, unresolved: true }
  if (producer !== server && !possible.has(producer)) {
    return unresolved
  }
  const remote = parseRemoteRuntimePtyId(ptyId)
  if (remote?.environmentId !== null || !remote.handle.trim() || possible.size > 2) {
    return unresolved
  }
  const owner = resolveTerminalPtyOwner(state, worktreeId, 'spawn')
  if (owner.kind !== 'runtime' || !possible.has(toRuntimeExecutionHostId(owner.environmentId))) {
    return unresolved
  }
  return possible.size === 1 ||
    isSshCheckoutOfServer(state, worktreeId, owner.environmentId, possible)
    ? { hosts: possible }
    : unresolved
}

/** A detected-only refresh may stamp the paired owner before the visible catalog catches up. */
function addPairedSshTwins(
  state: AppState,
  { worktreeId, producer }: DispatchPane,
  possible: Set<ExecutionHostId>
): void {
  for (const { hostId, runtimeOwnerEnvironmentId } of worktreeRows(state, worktreeId)) {
    const host = canonicalExecutionHostId(hostId)
    const environmentId = runtimeOwnerEnvironmentId?.trim()
    if (
      host &&
      isSshHost(host) &&
      environmentId &&
      toRuntimeExecutionHostId(environmentId) === producer &&
      (possible.has(producer) || possible.has(host))
    ) {
      possible.add(producer)
      possible.add(host)
    }
  }
}

/** The checkouts a dispatched pane may run in; undefined when it is another host's pane. */
export function resolveDispatchOwner(
  state: AppState,
  pane: DispatchPane
): DispatchOwner | undefined {
  const { owners, tabHost, producer, server, connectionId } = pane
  const ptyHost = getPtyExecutionHost(pane.ptyId)
  const local = producer === server
  // An absent owner cannot protect this pane from teardown of the last remaining checkout.
  if (
    ptyHost &&
    ptyHost !== 'foreign' &&
    (local || ptyHost === producer) &&
    !ownsPtyHost(pane, ptyHost)
  ) {
    return { hosts: owners, unresolved: true }
  }
  const possible = hostsNamedByTab(state, pane, ptyHost)
  if ([...possible].some((host) => !parseExecutionHostId(host))) {
    return { hosts: owners, unresolved: true }
  }
  if (server !== LOCAL_EXECUTION_HOST_ID && possible.delete(LOCAL_EXECUTION_HOST_ID)) {
    possible.add(server)
  }
  if (connectionId === null && ptyHost?.startsWith('ssh:') && !tabHost) {
    possible.add(server)
  }
  if (connectionId) {
    possible.add(getConnectionExecutionHostId(connectionId))
    if (local && !ptyHost && tabHost === undefined) {
      return { hosts: possible }
    }
  }
  if (ptyHost === 'foreign') {
    return resolveForeignPtyOwner(state, pane, possible)
  }
  if (ptyHost) {
    possible.add(ptyHost)
  } else if (!tabHost || parseExecutionHostId(tabHost)?.kind === 'runtime') {
    // A bare PTY runs on this computer (the paired host on web), or on a sole non-local owner.
    if (ownsServer(pane)) {
      possible.add(server)
    } else {
      for (const owner of [...owners].map(canonicalOrRaw)) {
        if (local ? isSshHost(owner) : owner === producer) {
          possible.add(owner)
        }
      }
      if (local && ![...possible].some(isSshHost)) {
        return { hosts: possible.size ? possible : owners, unresolved: true }
      }
    }
  }
  if (producer !== LOCAL_EXECUTION_HOST_ID) {
    addPairedSshTwins(state, pane, possible)
  }
  const mayRunFromLocal =
    local && (ptyHost !== null || possible.size > 1 || [...possible].some(isSshHost))
  return possible.has(producer) || mayRunFromLocal ? { hosts: possible } : undefined
}
