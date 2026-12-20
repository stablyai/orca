import { recordedWorkspaceOwner } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { findAgentPaneWorktreeId } from '@/store/slices/agent-status/pane-authority/agent-status-pane-key-tab-binding'
import type { AppState } from '@/store/types'
import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import { agentPaneConversationForEntry } from '@/store/slices/agent-status/conversation/agent-pane-conversation'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import {
  aiVaultHistoryAgents,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  promptsMatchSession,
  resolveOriginalPaneTarget,
  type OriginalPaneState,
  type AiVaultOriginalPaneTarget
} from './ai-vault-original-pane'

type LiveEntry = NonNullable<NonNullable<ReturnType<AcceptedAgentStatuses['get']>>>
type ConversationEntry = NonNullable<OriginalPaneState['agentConversationsByPaneKey'][string]>
type SleepingEntry = NonNullable<OriginalPaneState['sleepingAgentSessionsByPaneKey'][string]>

type ProviderIndex<T> = Map<string, T[]>
type AgentIndex<T> = Map<string, T[]>

export type AiVaultOriginalPaneIndex = {
  state: OriginalPaneState
  liveByProvider: ProviderIndex<LiveEntry>
  liveWithoutProviderByAgent: AgentIndex<LiveEntry>
  conversationsByProvider: ProviderIndex<ConversationEntry>
  conversationsWithoutProviderByAgent: AgentIndex<ConversationEntry>
  sleepingByProvider: ProviderIndex<SleepingEntry>
}

function providerKey(agent: string, sessionId: string): string {
  // NUL cannot collide with agent/session text, keeping identity pairs distinct.
  return `${agent}\u0000${sessionId}`
}

function appendToIndex<T>(index: Map<string, T[]>, key: string, value: T): void {
  const entries = index.get(key)
  if (entries) {
    entries.push(value)
  } else {
    index.set(key, [value])
  }
}

export function buildAiVaultOriginalPaneIndex(state: OriginalPaneState): AiVaultOriginalPaneIndex {
  const liveByProvider: ProviderIndex<LiveEntry> = new Map()
  const liveWithoutProviderByAgent: AgentIndex<LiveEntry> = new Map()
  const conversationsByProvider: ProviderIndex<ConversationEntry> = new Map()
  const conversationsWithoutProviderByAgent: AgentIndex<ConversationEntry> = new Map()
  const sleepingByProvider: ProviderIndex<SleepingEntry> = new Map()

  for (const entry of Array.from(state.agentStatusByPaneKey.values())) {
    if (!entry?.agentType) {
      continue
    }
    if (entry.providerSession) {
      appendToIndex(liveByProvider, providerKey(entry.agentType, entry.providerSession.id), entry)
    } else if (entry.providerSession === undefined) {
      appendToIndex(liveWithoutProviderByAgent, entry.agentType, entry)
    }
  }
  for (const conversation of Object.values(state.agentConversationsByPaneKey)) {
    if (
      state.agentStatusByPaneKey.get(conversation.paneKey) ||
      !agentPaneConversationForEntry(state, { ...conversation, agentType: conversation.agent })
    ) {
      continue
    }
    if (conversation.providerSession) {
      appendToIndex(
        conversationsByProvider,
        providerKey(conversation.agent, conversation.providerSession.id),
        conversation
      )
    } else {
      appendToIndex(conversationsWithoutProviderByAgent, conversation.agent, conversation)
    }
  }
  for (const record of Object.values(state.sleepingAgentSessionsByPaneKey)) {
    if (record) {
      appendToIndex(
        sleepingByProvider,
        providerKey(record.agent, record.providerSession.id),
        record
      )
    }
  }

  return {
    state,
    liveByProvider,
    liveWithoutProviderByAgent,
    conversationsByProvider,
    conversationsWithoutProviderByAgent,
    sleepingByProvider
  }
}

export function createLazyAiVaultOriginalPaneIndex(
  state: OriginalPaneState
): () => AiVaultOriginalPaneIndex {
  let index: AiVaultOriginalPaneIndex | null = null
  return () => {
    index ??= buildAiVaultOriginalPaneIndex(state)
    return index
  }
}

type PaneHint = { paneKey: string; worktreeId?: string; tabId?: string }

/** Exact provider-session panes in jump priority order; prompt matches are never ownership proof. */
function exactProviderPaneTiers(
  index: AiVaultOriginalPaneIndex,
  key: string
): readonly (readonly PaneHint[])[] {
  return [
    index.liveByProvider.get(key) ?? [],
    index.conversationsByProvider.get(key) ?? [],
    index.sleepingByProvider.get(key) ?? []
  ]
}

function resolvePaneHint(
  index: AiVaultOriginalPaneIndex,
  pane: PaneHint
): AiVaultOriginalPaneTarget | null {
  return resolveOriginalPaneTarget({
    state: index.state,
    paneKey: pane.paneKey,
    worktreeIdHint: pane.worktreeId,
    tabIdHint: pane.tabId
  })
}

export function findOriginalAiVaultSessionPaneInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession,
  includeWorkspace?: (worktreeId: string) => boolean
): AiVaultOriginalPaneTarget | null {
  for (const panes of exactProviderPaneTiers(
    index,
    providerKey(session.agent, session.sessionId)
  )) {
    for (const pane of panes) {
      const target = resolvePaneHint(index, pane)
      if (target && (!includeWorkspace || includeWorkspace(target.worktreeId))) {
        return target
      }
    }
  }

  const promptMatchedTargets: AiVaultOriginalPaneTarget[] = []
  for (const panes of [
    index.liveWithoutProviderByAgent.get(session.agent) ?? [],
    index.conversationsWithoutProviderByAgent.get(session.agent) ?? []
  ]) {
    for (const pane of panes) {
      const target = promptsMatchSession(session, pane) ? resolvePaneHint(index, pane) : null
      if (target && (!includeWorkspace || includeWorkspace(target.worktreeId))) {
        promptMatchedTargets.push(target)
      }
    }
  }
  return promptMatchedTargets.length === 1 ? promptMatchedTargets[0] : null
}

/** The one workspace holding this session's exact provider pane, tiered like jump. */
export function findAiVaultSessionPaneOwnerWorkspaceIdInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession
): string | null {
  // A child runs inside its parent's pane, so it follows the parent's owner.
  const key = providerKey(session.agent, session.subagent?.parentSessionId ?? session.sessionId)
  for (const panes of exactProviderPaneTiers(index, key)) {
    const owners = new Set<string>()
    for (const pane of panes) {
      const target = resolvePaneHint(index, pane)
      if (target) {
        owners.add(target.worktreeId)
      }
    }
    if (owners.size > 0) {
      return owners.size === 1 ? [...owners][0] : null
    }
  }
  return null
}

export function findAiVaultSessionLiveStateInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession,
  includeWorkspace?: (worktreeId: string) => boolean
): AgentDotState | null {
  const includeEntry = (entry: LiveEntry) => {
    if (!includeWorkspace) {
      return true
    }
    const workspaceId = entry.worktreeId ?? findAgentPaneWorktreeId(index.state, entry.paneKey)
    return !workspaceId || includeWorkspace(workspaceId)
  }
  const direct = index.liveByProvider
    .get(providerKey(session.agent, session.sessionId))
    ?.find(includeEntry)
  if (direct) {
    return agentRowDisplayDotState({ state: direct.state, entry: direct })
  }
  const promptMatchedStates: AgentDotState[] = []
  for (const entry of index.liveWithoutProviderByAgent.get(session.agent) ?? []) {
    if (promptsMatchSession(session, entry) && includeEntry(entry)) {
      promptMatchedStates.push(agentRowDisplayDotState({ state: entry.state, entry }))
    }
  }
  return promptMatchedStates.length === 1 ? promptMatchedStates[0] : null
}

export function isAiVaultSessionOpenForBulkDelete(
  index: AiVaultOriginalPaneIndex,
  tabs: AppState['unifiedTabsByWorktree'],
  session: AiVaultSession
): boolean {
  // Only a known different host can rule out an open copy before an irreversible delete.
  const onHost = (workspaceId: string) => {
    const owner = recordedWorkspaceOwner(index.state, workspaceId)
    return owner === null || owner === session.executionHostId
  }
  const chat = session.structuredSession
  if (
    chat &&
    tabs[chat.workspaceId]?.some(
      (tab) =>
        tab.contentType === 'agent-session' &&
        tab.entityId === chat.sessionId &&
        (tab.executionHostId
          ? tab.executionHostId === session.executionHostId
          : onHost(tab.worktreeId))
    )
  ) {
    return true
  }
  return aiVaultHistoryAgents(session.agent).some((agent) => {
    const row = agent === session.agent ? session : { ...session, agent }
    return Boolean(
      findAiVaultSessionLiveStateInIndex(index, row, onHost) ||
      findOriginalAiVaultSessionPaneInIndex(index, row, onHost)
    )
  })
}
