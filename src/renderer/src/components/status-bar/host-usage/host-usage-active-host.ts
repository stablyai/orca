import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

function hostOfWorktree(state: AppState, worktreeId: string | null): ExecutionHostId {
  return getResolvedExecutionHostIdForWorktree(state, worktreeId) ?? LOCAL_EXECUTION_HOST_ID
}

/** The host the focused workspace runs on; null for direct SSH, which has no status route. */
export function selectActiveUsageHostId(state: AppState): ExecutionHostId | null {
  const parsed = parseExecutionHostId(hostOfWorktree(state, state.activeWorktreeId))
  return !parsed || parsed.kind === 'ssh' ? null : parsed.id
}

export function usageHostTarget(hostId: ExecutionHostId | null): RuntimeClientTarget | null {
  const parsed = parseExecutionHostId(hostId)
  if (!parsed || parsed.kind === 'ssh') {
    return null
  }
  return parsed.kind === 'runtime'
    ? { kind: 'environment', environmentId: parsed.environmentId }
    : { kind: 'local' }
}

/** Agents in this client's open tabs on that host whose tab opened since local midnight. */
export function countAgentsStartedTodayOnHost(
  state: AppState,
  hostId: ExecutionHostId,
  nowMs = Date.now()
): number {
  const midnight = new Date(nowMs)
  midnight.setHours(0, 0, 0, 0)
  const since = midnight.getTime()
  const agentTabIds = new Set<string>()
  for (const entry of state.agentStatusByPaneKey.values()) {
    const tabId = parseAgentStatusPaneIdentity(entry.paneKey)?.tabId
    if (tabId) {
      agentTabIds.add(tabId)
    }
  }
  let count = 0
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.tabsByWorktree)) {
    if (hostOfWorktree(state, worktreeId) !== hostId) {
      continue
    }
    for (const tab of tabs) {
      if (tab.createdAt >= since && agentTabIds.has(tab.id)) {
        count++
      }
    }
  }
  return count
}
