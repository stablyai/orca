import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { AppState } from '../../types'
import {
  findIndexedWorktrees,
  findIndexedDetectedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  canonicalExecutionHostId,
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'

type DispatchesByTab = Map<string, { leafId: string; producer: ExecutionHostId }[]>
type Contexts = AppState['runtimeAgentOrchestrationByPaneKey']
let dispatchCache:
  | {
      server: ExecutionHostId
      local: Contexts
      remote: AppState['remoteAgentOrchestrationByHost']
      byTab: DispatchesByTab
    }
  | undefined

export function activeDispatchesByTab(state: AppState): {
  server: ExecutionHostId
  byTab: DispatchesByTab
} {
  const { runtimeAgentOrchestrationByPaneKey: local, remoteAgentOrchestrationByHost: remote } =
    state
  const paired = getPairedWebClientEnvironmentId(state)
  const server = paired ? toRuntimeExecutionHostId(paired) : LOCAL_EXECUTION_HOST_ID
  if (
    dispatchCache &&
    dispatchCache.server === server &&
    dispatchCache.local === local &&
    dispatchCache.remote === remote
  ) {
    return dispatchCache
  }
  const byTab: DispatchesByTab = new Map()
  // Retain the producer even when conflicting terminal stamps keep the row out of the sidebar.
  function add(contexts: Contexts, producer: ExecutionHostId): void {
    for (const [key, context] of Object.entries(contexts)) {
      if (context.dispatchStatus !== 'pending' && context.dispatchStatus !== 'dispatched') {
        continue
      }
      const pane = parsePaneKey(key)
      if (!pane) {
        continue
      }
      const tabs =
        producer === LOCAL_EXECUTION_HOST_ID
          ? [pane.tabId]
          : [
              pane.tabId,
              toWebTerminalSurfaceTabId(pane.tabId),
              toWebTerminalSurfaceTabId(pane.tabId + HOST_TERMINAL_SURFACE_SEPARATOR + pane.leafId)
            ]
      for (const tabId of tabs) {
        const list = byTab.get(tabId) ?? []
        list.push({ leafId: pane.leafId, producer })
        byTab.set(tabId, list)
      }
    }
  }
  add(local ?? {}, server)
  for (const [id, contexts] of Object.entries(remote ?? {})) {
    const host = parseExecutionHostId(id)
    if (host?.kind === 'runtime') {
      add(contexts, toRuntimeExecutionHostId(host.environmentId))
    }
  }
  dispatchCache = { server, local, remote, byTab }
  return dispatchCache
}

// Each named checkout needs its own stop consent. Unidentified workers stay a hard refusal.
type DispatchOwner = { hosts: ReadonlySet<ExecutionHostId>; unresolved?: true }

export function resolveDispatchOwner(
  state: AppState,
  worktreeId: string,
  owners: ReadonlySet<ExecutionHostId>,
  tabId: string,
  tabHost: ExecutionHostId | null | undefined,
  ptyId: string,
  producer: ExecutionHostId,
  server: ExecutionHostId,
  connectionId: string | null | undefined
): DispatchOwner | undefined {
  const ptyHost = getPtyExecutionHost(ptyId)
  const local = producer === server
  const paired = server !== LOCAL_EXECUTION_HOST_ID
  const possible = new Set<ExecutionHostId>()
  if (tabHost) {
    possible.add(canonicalExecutionHostId(tabHost) ?? tabHost)
  } else if (tabHost === null) {
    // Conflicting stamps are collapsed to null by the activity index.
    for (const stamp of state.unifiedTabsByWorktree[worktreeId] ?? []) {
      if (
        stamp.executionHostId &&
        ((stamp.contentType === 'terminal' && stamp.entityId === tabId) ||
          (stamp.contentType === 'agent-session' && stamp.id === tabId))
      ) {
        possible.add(canonicalExecutionHostId(stamp.executionHostId) ?? stamp.executionHostId)
      }
    }
  }
  if ([...possible].some((host) => !parseExecutionHostId(host))) {
    return { hosts: owners, unresolved: true }
  }
  if (paired && possible.delete(LOCAL_EXECUTION_HOST_ID)) {
    possible.add(server)
  }
  if (connectionId) {
    const hook = getConnectionExecutionHostId(connectionId)
    if (local && !ptyHost && tabHost === undefined) {
      possible.add(hook)
      return { hosts: possible }
    }
    possible.add(hook)
  }
  const aliases = () => [
    ...findIndexedWorktrees(selectWorktreesByRepo(state), worktreeId),
    ...findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId)
  ]
  if (ptyHost === 'foreign') {
    const kind = ptyId.startsWith('ssh:') ? 'ssh' : 'runtime'
    for (const host of owners) {
      if (parseExecutionHostId(host)?.kind === kind) {
        possible.add(canonicalExecutionHostId(host) ?? host)
      }
    }
    if (!local && !possible.has(producer)) {
      return undefined
    }
    const remote = parseRemoteRuntimePtyId(ptyId)
    if (remote?.environmentId === null && remote.handle.trim() && possible.size <= 2) {
      // Legacy IDs follow the same unambiguous owner as terminal retirement.
      const owner = resolveTerminalPtyOwner(state, worktreeId, 'spawn')
      if (owner.kind === 'runtime' && possible.has(toRuntimeExecutionHostId(owner.environmentId))) {
        if (
          possible.size === 1 ||
          aliases().some(
            ({ hostId, runtimeOwnerEnvironmentId }) =>
              hostId &&
              parseExecutionHostId(hostId)?.kind === 'ssh' &&
              possible.has(hostId) &&
              runtimeOwnerEnvironmentId === owner.environmentId
          )
        ) {
          return { hosts: possible }
        }
      }
    }
    return { hosts: possible.size ? possible : owners, unresolved: true }
  }
  if (ptyHost) {
    possible.add(ptyHost)
  } else if (!tabHost || parseExecutionHostId(tabHost)?.kind === 'runtime') {
    // A bare PTY runs on this computer (the paired host on web), or on a sole non-local owner.
    if (
      owners.has(server) ||
      (paired && [...owners].some((id) => canonicalExecutionHostId(id) === server))
    ) {
      possible.add(server)
    } else {
      for (const host of owners) {
        const owner = canonicalExecutionHostId(host) ?? host
        if (local ? parseExecutionHostId(owner)?.kind === 'ssh' : owner === producer) {
          possible.add(owner)
        }
      }
      if (local && ![...possible].some((host) => parseExecutionHostId(host)?.kind === 'ssh')) {
        return { hosts: possible.size ? possible : owners, unresolved: true }
      }
    }
  }
  // A detected-only refresh may stamp the paired owner before the visible catalog catches up.
  if (producer !== LOCAL_EXECUTION_HOST_ID) {
    for (const { hostId, runtimeOwnerEnvironmentId } of aliases()) {
      if (
        hostId &&
        parseExecutionHostId(hostId)?.kind === 'ssh' &&
        runtimeOwnerEnvironmentId &&
        toRuntimeExecutionHostId(runtimeOwnerEnvironmentId) === producer &&
        (possible.has(producer) || possible.has(hostId))
      ) {
        possible.add(producer)
        possible.add(hostId)
      }
    }
  }
  const fromLocal =
    local &&
    (possible.size > 1 || [...possible].some((host) => parseExecutionHostId(host)?.kind === 'ssh'))
  if (!possible.has(producer) && !fromLocal) {
    return undefined
  }
  return { hosts: possible }
}
