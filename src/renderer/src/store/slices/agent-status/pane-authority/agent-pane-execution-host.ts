import type { AppState } from '../../../types'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { getConnectionExecutionHostId } from '#shared/execution-host/execution-host'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import {
  resolveStructuredAgentSessionOwner,
  structuredAgentSessionOwnerForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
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
  // A tabless chat still belongs to its workspace host; a missing connectionId would otherwise read as local.
  if (chatPaneKeySessionId(paneKey) && entry?.worktreeId) {
    const owner = resolveStructuredAgentSessionOwner(state, entry.worktreeId)
    if (owner) {
      return owner
    }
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
  if (!ptyId && entry?.connectionId === undefined && fallbackHostId) {
    return fallbackHostId
  }
  return getConnectionExecutionHostId(entry?.connectionId)
}
