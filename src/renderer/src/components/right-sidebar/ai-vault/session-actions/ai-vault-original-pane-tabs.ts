import { agentPaneConversationForEntry } from '@/store/slices/agent-status/conversation/agent-pane-conversation'
import {
  resolveStructuredAgentSessionOwner,
  structuredAgentSessionOwnerForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  aiVaultHistoryAgents,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  resolveOriginalPaneTarget,
  type AiVaultOriginalPaneTarget,
  type OriginalPaneState
} from './ai-vault-original-pane'

function matchesHistoryAgent(
  session: Pick<AiVaultSession, 'agent'>,
  paneAgent: string | undefined
): boolean {
  // OSC 7501 reports OpenCode 2 panes as `opencode` while Session History labels them `opencode2`.
  return paneAgent !== undefined && aiVaultHistoryAgents(session.agent).some((a) => a === paneAgent)
}

/** Every terminal pane that exactly owns this provider session, across all its tabs. */
export function findAllOriginalAiVaultSessionPanes(
  state: OriginalPaneState,
  session: AiVaultSession
): AiVaultOriginalPaneTarget[] {
  const panesByLeaf = new Map<string, AiVaultOriginalPaneTarget>()
  const add = (target: AiVaultOriginalPaneTarget | null): void => {
    if (!target || !aiVaultPaneMatchesSessionHost(state, target, session)) {
      return
    }
    const key = `${target.tabId}\0${target.leafId}`
    if (!panesByLeaf.has(key)) {
      panesByLeaf.set(key, target)
    }
  }

  for (const entry of Array.from(state.agentStatusByPaneKey.values())) {
    if (
      matchesHistoryAgent(session, entry.agentType) &&
      entry.providerSession?.id === session.sessionId
    ) {
      add(
        resolveOriginalPaneTarget({
          state,
          paneKey: entry.paneKey,
          worktreeIdHint: entry.worktreeId,
          tabIdHint: entry.tabId
        })
      )
    }
  }

  for (const conversation of Object.values(state.agentConversationsByPaneKey)) {
    if (
      state.agentStatusByPaneKey.get(conversation.paneKey) ||
      !matchesHistoryAgent(session, conversation.agent) ||
      !agentPaneConversationForEntry(state, { ...conversation, agentType: conversation.agent }) ||
      conversation.providerSession?.id !== session.sessionId
    ) {
      continue
    }
    add(
      resolveOriginalPaneTarget({
        state,
        paneKey: conversation.paneKey,
        worktreeIdHint: conversation.worktreeId
      })
    )
  }

  for (const record of Object.values(state.sleepingAgentSessionsByPaneKey)) {
    if (
      matchesHistoryAgent(session, record.agent) &&
      record.providerSession?.id === session.sessionId
    ) {
      add(
        resolveOriginalPaneTarget({
          state,
          paneKey: record.paneKey,
          worktreeIdHint: record.worktreeId,
          tabIdHint: record.tabId
        })
      )
    }
  }
  return [...panesByLeaf.values()]
}

export function aiVaultPaneMatchesSessionHost(
  state: OriginalPaneState,
  target: AiVaultOriginalPaneTarget,
  session: Pick<AiVaultSession, 'executionHostId'>
): boolean {
  // A twin workspace id names no single host, so the pane's tab stamp outranks the workspace owner.
  const tab = state.unifiedTabsByWorktree?.[target.worktreeId]?.find(
    (candidate) => candidate.id === target.tabId
  )
  const owner = tab
    ? structuredAgentSessionOwnerForTab(state, tab)
    : resolveStructuredAgentSessionOwner(state, target.worktreeId)
  return owner
    ? owner === session.executionHostId
    : session.executionHostId === LOCAL_EXECUTION_HOST_ID
}
