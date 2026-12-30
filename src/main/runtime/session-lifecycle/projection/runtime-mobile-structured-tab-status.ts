import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isStructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentVerdictFields } from '../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type {
  RuntimeMobileSessionAgentTab,
  RuntimeMobileSessionAgentTabStatus
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'

function chatConversationId(sessionId: string): string | undefined {
  const chat = getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
  const head = chat && agentSessionProviderHandleChainHead(chat.providerHandleChain)
  return head
    ? structuredAgentRuntimeMetadata(chat.provider)?.sessionHistory.rowSessionId(head)
    : undefined
}

/** A chat tab with the state it shows: the host's own structured row for its session, as desktop draws it. */
export function withStructuredChatStatus(
  listed: RuntimeMobileSessionAgentTab,
  worktreeId: string,
  getRowsForPane: (paneKey: string) => readonly AgentStatusIpcPayload[]
): RuntimeMobileSessionAgentTab {
  const conversationId = chatConversationId(listed.sessionId)
  const tab = conversationId ? { ...listed, conversationId } : listed
  const paneKey = chatPaneKey(tab.sessionId)
  let row: AgentStatusIpcPayload | undefined
  for (const candidate of getRowsForPane(paneKey)) {
    if (
      candidate.worktreeId === worktreeId &&
      candidate.restoredUnconfirmed !== true &&
      candidate.providerSessionOnly !== true &&
      (!row || candidate.receivedAt > row.receivedAt)
    ) {
      row = candidate
    }
  }
  if (!row) {
    return tab
  }
  const chatStatus: RuntimeMobileSessionAgentTabStatus = {
    state: row.state,
    ...(row.workingMode ? { workingMode: row.workingMode } : {}),
    ...agentVerdictFields(row),
    updatedAt: row.receivedAt,
    ...(row.evidenceObservedAt !== undefined ? { evidenceObservedAt: row.evidenceObservedAt } : {}),
    ...(row.structuredHost === 'owned' ? { structuredHostOwned: true as const } : {})
  }
  return {
    ...tab,
    ...(row.agentType && isStructuredAgentId(row.agentType) ? { agent: row.agentType } : {}),
    chatStatus
  }
}
