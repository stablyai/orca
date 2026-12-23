import type { AppState } from '../../types'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectWorktreesByRepo } from '../../workspaces/catalog/workspace-record-fields'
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

// A set means the live pane may belong to any of its named hosts. Approval for one cannot cover another.
export type DispatchOwner = ExecutionHostId | Set<ExecutionHostId>

export function mergeDispatchOwner(
  current: DispatchOwner | undefined,
  next: DispatchOwner
): DispatchOwner {
  if (!current || next === current) {
    return next
  }
  return new Set([
    ...(typeof current === 'string' ? [current] : current),
    ...(typeof next === 'string' ? [next] : next)
  ])
}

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
    return new Set(owners)
  }
  if (paired && possible.delete(LOCAL_EXECUTION_HOST_ID)) {
    possible.add(server)
  }
  if (connectionId) {
    const hook = getConnectionExecutionHostId(connectionId)
    if (local && !ptyHost && tabHost === undefined) {
      return hook
    }
    possible.add(hook)
  }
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
    return possible.size ? possible : new Set(owners)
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
        return possible.size ? possible : new Set(owners)
      }
    }
  }
  // An SSH checkout behind a paired server carries both its physical and logical host.
  if (possible.size === 2 && possible.has(producer) && producer !== LOCAL_EXECUTION_HOST_ID) {
    const rows = selectWorktreesByRepo(state)
    const owner = findIndexedWorktreeOwnerForHost(rows, worktreeId, producer)
    const physical = owner?.hostId
    if (
      physical &&
      parseExecutionHostId(physical)?.kind === 'ssh' &&
      possible.has(physical) &&
      findIndexedWorktreeOwnerForHost(rows, worktreeId, physical) === owner
    ) {
      return producer
    }
  }
  const fromLocal =
    local &&
    (possible.size > 1 || [...possible].some((host) => parseExecutionHostId(host)?.kind === 'ssh'))
  if (!possible.has(producer) && !fromLocal) {
    return undefined
  }
  return possible.size === 1 ? possible.values().next().value : possible
}
