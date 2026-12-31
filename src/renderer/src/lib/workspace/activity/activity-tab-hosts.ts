import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { resolveStructuredAgentSessionOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import {
  getConnectionExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'

export type ActivityTabHostIndex = Map<string, Map<string, ExecutionHostId | null>>

const tabHostsByBucket = new WeakMap<
  readonly Tab[],
  { hosts: Map<string, ExecutionHostId | null> | null }
>()

/** Owner inputs for the activity build currently resolving tabless chat hosts. */
let boundActivityWorkspaceOwnerState: WorktreeRuntimeOwnerState | undefined

/** Bind catalog inputs for one synchronous activity build; restore the previous bind after. */
export function bindActivityWorkspaceOwnerState(
  state: WorktreeRuntimeOwnerState | undefined
): WorktreeRuntimeOwnerState | undefined {
  const previous = boundActivityWorkspaceOwnerState
  boundActivityWorkspaceOwnerState = state
  return previous
}

/** The host each of one workspace's tabs names, or null when none does; the same map while its tabs hold. */
export function activityTabHostsOf(
  tabs: readonly Tab[]
): Map<string, ExecutionHostId | null> | null {
  const cached = tabHostsByBucket.get(tabs)
  if (cached) {
    return cached.hosts
  }
  let byTabId: Map<string, ExecutionHostId | null> | null = null
  for (const tab of tabs) {
    if (
      (tab.contentType !== 'terminal' && tab.contentType !== 'agent-session') ||
      !tab.executionHostId
    ) {
      continue
    }
    byTabId ??= new Map()
    const contextTabId = tab.contentType === 'terminal' ? tab.entityId : tab.id
    const existing = byTabId.get(contextTabId)
    byTabId.set(
      contextTabId,
      existing === undefined || existing === tab.executionHostId ? tab.executionHostId : null
    )
  }
  tabHostsByBucket.set(tabs, { hosts: byTabId })
  return byTabId
}

export function buildActivityTabHostIndex(
  unifiedTabsByWorktree?: Record<string, Tab[]>
): ActivityTabHostIndex {
  const index: ActivityTabHostIndex = new Map()
  for (const [worktreeId, tabs] of Object.entries(unifiedTabsByWorktree ?? {})) {
    const byTabId = activityTabHostsOf(tabs)
    if (byTabId) {
      index.set(worktreeId, byTabId)
    }
  }
  return index
}

export function resolveActivityExecutionHostId(
  tabId: string,
  entry: AgentStatusEntry,
  terminalPtyId: string | null | undefined,
  tabHosts: ReadonlyMap<string, ExecutionHostId | null> | null | undefined,
  state?: WorktreeRuntimeOwnerState
): ExecutionHostId | undefined {
  const tabHostId = tabHosts?.get(tabId)
  if (tabHostId) {
    return tabHostId
  }
  // Resolve runtime PTY ownership before null connectionId can be mistaken for local.
  const runtimeEnvironmentId = getRemoteRuntimePtyEnvironmentId(terminalPtyId ?? '')
  if (runtimeEnvironmentId) {
    return toRuntimeExecutionHostId(runtimeEnvironmentId)
  }
  // A tabless chat still belongs to its workspace host; a missing connectionId would otherwise name none.
  const ownerState = state ?? boundActivityWorkspaceOwnerState
  if (ownerState && chatPaneKeySessionId(entry.paneKey) && entry.worktreeId) {
    const owner = resolveStructuredAgentSessionOwner(ownerState, entry.worktreeId)
    if (owner) {
      return owner
    }
  }
  // A mirrored row's connectionId is its server's own, so it names no host here.
  if (entry.mirroredFromHostId) {
    return entry.mirroredFromHostId
  }
  if (entry.connectionId !== undefined) {
    return getConnectionExecutionHostId(entry.connectionId)
  }
  const connectionId = parseAppSshPtyId(terminalPtyId ?? '')?.connectionId
  return connectionId ? toSshExecutionHostId(connectionId) : undefined
}
