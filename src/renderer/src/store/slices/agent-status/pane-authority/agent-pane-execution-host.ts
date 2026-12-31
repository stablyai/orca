import type { AppState } from '../../../types'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { getConnectionExecutionHostId } from '#shared/execution-host/execution-host'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

/** Resolve the same pane owner for sidebar rows and explicit workspace reads. */
export function getAgentPaneExecutionHost(
  state: Pick<AppState, 'unifiedTabsByWorktree' | 'terminalLayoutsByTabId' | 'ptyIdsByTabId'> &
    WorktreeRuntimeOwnerState,
  paneKey: string,
  entry: AgentStatusEntry | undefined,
  fallbackPtyId?: string | null,
  fallbackHostId?: ExecutionHostId
) {
  const tab = getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree).get(paneKey)
  if (tab) {
    return structuredAgentSessionOwnerForTab(state, tab)
  }
  const parsed = parsePaneKey(paneKey)
  const ptyId =
    (parsed && state.terminalLayoutsByTabId[parsed.tabId]?.ptyIdsByLeafId?.[parsed.leafId]) ??
    entry?.terminalHandle ??
    fallbackPtyId ??
    (parsed ? state.ptyIdsByTabId[parsed.tabId]?.[0] : undefined)
  const ptyHost = getPtyExecutionHost(ptyId)
  if (ptyHost !== null) {
    return ptyHost
  }
  // A mirrored row's connectionId is its server's own, so it names no host here.
  if (entry?.mirroredFromHostId) {
    return entry.mirroredFromHostId
  }
  // A chat row outlives its tab (a tabless bot session, a closed chat): its tab stamp or workspace
  // still names the host when no live binding does.
  if (!ptyId && entry?.connectionId === undefined) {
    if (fallbackHostId) {
      return fallbackHostId
    }
    if (entry?.worktreeId) {
      const owner = structuredAgentSessionOwnerForTab(state, { worktreeId: entry.worktreeId })
      if (owner) {
        return owner
      }
    }
  }
  return getConnectionExecutionHostId(entry?.connectionId)
}
