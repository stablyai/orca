import { getStructuredAgentSessionTabsByPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AppState } from '@/store/types'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import { recordedWorkspaceOwner } from '@/lib/workspace/ownership/recorded-workspace-owner'
import {
  aiVaultHistoryAgents,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  resolveOriginalPaneTarget,
  type AiVaultOriginalPaneTarget,
  type OriginalPaneState
} from './ai-vault-original-pane'

export type OpenTabLookupState = OriginalPaneState & Pick<AppState, 'unifiedTabsByWorktree'>

function matchesHistoryAgent(
  session: Pick<AiVaultSession, 'agent'>,
  paneAgent: string | undefined
): boolean {
  // OSC 7501 reports OpenCode 2 panes as `opencode` while Session History labels them `opencode2`.
  return paneAgent !== undefined && aiVaultHistoryAgents(session.agent).some((a) => a === paneAgent)
}

/** Every terminal pane that exactly owns this provider session, across all its tabs. */
export function findAllOriginalAiVaultSessionPanes(
  state: OpenTabLookupState,
  session: AiVaultSession
): AiVaultOriginalPaneTarget[] {
  const panesByLeaf = new Map<string, AiVaultOriginalPaneTarget>()
  const add = (target: AiVaultOriginalPaneTarget | null, handle?: string): void => {
    if (!target || !aiVaultPaneMatchesSessionHost(state, target, session, handle)) {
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
        }),
        entry.paneSleep?.ptyId ?? entry.terminalHandle
      )
    }
  }

  for (const conversation of Object.values(state.agentConversationsByPaneKey)) {
    if (
      state.agentStatusByPaneKey.get(conversation.paneKey) ||
      !matchesHistoryAgent(session, conversation.agent) ||
      conversation.executionHostId !== session.executionHostId ||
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
    const current = state.agentStatusByPaneKey.get(record.paneKey)
    // A live checkpoint can outlast the agent that wrote it.
    if (
      current
        ? !current.paneSleep ||
          current.providerSession ||
          !matchesHistoryAgent(session, current.agentType)
        : state.agentConversationsByPaneKey[record.paneKey]?.providerSession
    ) {
      continue
    }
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
        }),
        current?.paneSleep?.ptyId ?? record.terminalHandle
      )
    }
  }
  return [...panesByLeaf.values()]
}

export function aiVaultPaneMatchesSessionHost(
  state: OpenTabLookupState,
  target: AiVaultOriginalPaneTarget,
  session: Pick<AiVaultSession, 'executionHostId'>,
  handle?: string,
  connectionId?: string | null
): boolean {
  const { worktreeId, tabId, leafId } = target
  if (!isOwnWorkspaceKey(worktreeId)) {
    return false
  }
  const layout = state.terminalLayoutsByTabId[tabId]
  // A tab's primary PTY can belong to a sibling in a split.
  const ptyHost = getPtyExecutionHost(
    layout?.ptyIdsByLeafId?.[leafId] ??
      handle ??
      (layout?.root?.type === 'leaf'
        ? state.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.ptyId
        : undefined)
  )
  if (ptyHost && ptyHost !== 'foreign') {
    return ptyHost === session.executionHostId
  }
  if (!ptyHost && layout?.ptyIdsByLeafId?.[leafId] && connectionId !== undefined) {
    return getConnectionExecutionHostId(connectionId) === session.executionHostId
  }
  const owner =
    aiVaultTerminalTabHost(state, worktreeId, tabId) ?? legacySessionTabHost(state, worktreeId)
  return (
    owner === session.executionHostId &&
    !(ptyHost === 'foreign' && owner === LOCAL_EXECUTION_HOST_ID)
  )
}

// Chat and pre-mount status rows can have an owner without a terminal layout.
export function aiVaultStatusMatchesSessionHost(
  state: OpenTabLookupState,
  entry: AgentStatusEntry,
  session: Pick<AiVaultSession, 'executionHostId'>
): boolean {
  const { worktreeId, tabId, paneKey } = entry
  const chat = getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree).get(paneKey)
  if (chat) {
    return (
      isOwnWorkspaceKey(chat.worktreeId) &&
      structuredAgentSessionOwnerForTab(state, chat) === session.executionHostId
    )
  }
  const target = resolveOriginalPaneTarget({
    state,
    paneKey,
    worktreeIdHint: worktreeId,
    tabIdHint: tabId
  })
  const handle = entry.paneSleep?.ptyId ?? entry.terminalHandle
  const connectionId = entry.paneSleep ? undefined : entry.connectionId
  if (target) {
    return aiVaultPaneMatchesSessionHost(state, target, session, handle, connectionId)
  }
  if (!worktreeId || !isOwnWorkspaceKey(worktreeId)) {
    return false
  }
  const owner =
    getPtyExecutionHost(handle) ??
    (connectionId === undefined ? undefined : getConnectionExecutionHostId(connectionId)) ??
    (tabId ? aiVaultTerminalTabHost(state, worktreeId, tabId) : undefined) ??
    legacySessionTabHost(state, worktreeId)
  return owner === session.executionHostId
}

export function aiVaultTerminalTabHost(
  state: OpenTabLookupState,
  worktreeId: string,
  tabId: string
) {
  return state.unifiedTabsByWorktree[worktreeId]?.find(
    (tab) => tab.contentType === 'terminal' && tab.entityId === tabId
  )?.executionHostId
}

export function legacySessionTabHost(state: OriginalPaneState, worktreeId: string) {
  const host = recordedWorkspaceOwner(state, worktreeId)
  const restored = state.restoredRuntimeHostIdByWorkspaceSessionKey?.[worktreeId]
  return restored && restored !== host ? null : host
}
