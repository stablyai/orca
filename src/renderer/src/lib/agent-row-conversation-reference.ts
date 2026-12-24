import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import {
  getConnectionExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isAiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { getAgentRowPrimaryText } from '../../../shared/agent-status/presentation/agent-row-primary-text'
import type { ConversationReferenceCreate } from '../../../shared/conversation-reference'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { structuredChatTabById } from './agent-session/tab-identity/structured-chat-tab-index'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from './workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store'

/** Whether the row names a conversation a reference could be made from, read without the store. */
export function canReferenceAgentRow(row: DashboardAgentRow): boolean {
  return (
    row.rowSource !== 'subagent' &&
    (row.entry.structuredHostOwned === true ||
      (Boolean(row.entry.providerSession) && isAiVaultAgent(row.agentType)))
  )
}

export function agentRowConversationReference(
  row: DashboardAgentRow,
  title?: string
): ConversationReferenceCreate | null {
  if (row.rowSource === 'subagent') {
    return null
  }
  const state = useAppStore.getState()
  const tab = structuredChatTabById(state.unifiedTabsByWorktree, row.tab.worktreeId, row.tab.id)
  const label = sliceAtCodeUnitLimit(
    title || getAgentRowPrimaryText(row.entry) || row.agentType,
    1024
  )
  if (tab) {
    const owner = structuredAgentSessionOwnerForTab(state, tab)
    if (!owner) {
      return null
    }
    return {
      source: { kind: 'structured', sessionId: tab.entityId, workspaceId: tab.worktreeId },
      title: label,
      executionHostId: owner
    }
  }
  const provider = row.entry.providerSession
  if (!provider || !isAiVaultAgent(row.agentType)) {
    return null
  }
  const environment = runtimeEnvironmentIdOrLocalUnlessTwin(state, row.tab.worktreeId)
  return {
    source: { kind: 'transcript', agent: row.agentType, sessionId: provider.id },
    title: label,
    executionHostId: environment
      ? toRuntimeExecutionHostId(environment)
      : getConnectionExecutionHostId(row.entry.connectionId)
  }
}
