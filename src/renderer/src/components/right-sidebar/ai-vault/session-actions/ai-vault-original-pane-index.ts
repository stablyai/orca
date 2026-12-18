import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  promptsMatchSession,
  resolveOriginalPaneTarget,
  type AiVaultOriginalPaneTarget
} from './ai-vault-original-pane'
import { sweepTreatsAsFinished } from '@/lib/agent-session/resume/swept-sleep-record-settlement'
import {
  aiVaultPaneMatchesSessionHost,
  aiVaultStatusMatchesSessionHost,
  type OpenTabLookupState
} from './ai-vault-original-pane-tabs'

type LiveEntry = NonNullable<ReturnType<AcceptedAgentStatuses['get']>>
type ConversationEntry = NonNullable<OpenTabLookupState['agentConversationsByPaneKey'][string]>
type SleepingEntry = NonNullable<OpenTabLookupState['sleepingAgentSessionsByPaneKey'][string]>

type ProviderIndex<T> = Map<string, T[]>
type AgentIndex<T> = Map<string, T[]>

export type AiVaultOriginalPaneIndex = {
  state: OpenTabLookupState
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

/** One OpenCode store holds both versions' sessions, so both labels share an index key. */
function historyAgentKey(agent: string): string {
  return agent === 'opencode2' ? 'opencode' : agent
}

function appendToIndex<T>(index: Map<string, T[]>, key: string, value: T): void {
  const entries = index.get(key)
  if (entries) {
    entries.push(value)
  } else {
    index.set(key, [value])
  }
}

export function buildAiVaultOriginalPaneIndex(state: OpenTabLookupState): AiVaultOriginalPaneIndex {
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
      appendToIndex(
        liveByProvider,
        providerKey(historyAgentKey(entry.agentType), entry.providerSession.id),
        entry
      )
    } else if (entry.providerSession === undefined) {
      appendToIndex(liveWithoutProviderByAgent, historyAgentKey(entry.agentType), entry)
    }
  }
  for (const conversation of Object.values(state.agentConversationsByPaneKey)) {
    if (state.agentStatusByPaneKey.get(conversation.paneKey)) {
      continue
    }
    if (conversation.providerSession) {
      appendToIndex(
        conversationsByProvider,
        providerKey(historyAgentKey(conversation.agent), conversation.providerSession.id),
        conversation
      )
    } else {
      appendToIndex(
        conversationsWithoutProviderByAgent,
        historyAgentKey(conversation.agent),
        conversation
      )
    }
  }
  for (const record of Object.values(state.sleepingAgentSessionsByPaneKey)) {
    if (record) {
      appendToIndex(
        sleepingByProvider,
        providerKey(historyAgentKey(record.agent), record.providerSession.id),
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
  state: OpenTabLookupState
): () => AiVaultOriginalPaneIndex {
  let index: AiVaultOriginalPaneIndex | null = null
  return () => {
    index ??= buildAiVaultOriginalPaneIndex(state)
    return index
  }
}

function paneForSession(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession,
  entry: LiveEntry | SleepingEntry | ConversationEntry
): AiVaultOriginalPaneTarget | null {
  if ('executionHostId' in entry && entry.executionHostId !== session.executionHostId) {
    return null
  }
  const target = resolveOriginalPaneTarget({
    state: index.state,
    paneKey: entry.paneKey,
    worktreeIdHint: entry.worktreeId,
    tabIdHint: 'tabId' in entry ? entry.tabId : undefined
  })
  const handle = 'terminalHandle' in entry ? entry.terminalHandle : undefined
  const transport = 'agentType' in entry && !entry.paneSleep ? entry.connectionId : undefined
  return target && aiVaultPaneMatchesSessionHost(index.state, target, session, handle, transport)
    ? target
    : null
}

export function findOriginalAiVaultSessionPaneInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession
): AiVaultOriginalPaneTarget | null {
  const agent = historyAgentKey(session.agent)
  const key = providerKey(agent, session.sessionId)
  for (const entries of [
    index.liveByProvider.get(key),
    index.conversationsByProvider.get(key),
    index.sleepingByProvider.get(key)
  ]) {
    for (const entry of entries ?? []) {
      const target = paneForSession(index, session, entry)
      if (target) {
        return target
      }
    }
  }
  let match: AiVaultOriginalPaneTarget | null = null
  for (const entries of [
    index.liveWithoutProviderByAgent.get(agent),
    index.conversationsWithoutProviderByAgent.get(agent)
  ]) {
    for (const entry of entries ?? []) {
      if (!promptsMatchSession(session, entry)) {
        continue
      }
      const target = paneForSession(index, session, entry)
      if (target) {
        if (match) {
          return null
        }
        match = target
      }
    }
  }
  return match
}

export function findAiVaultSessionLiveStateInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession
): AgentDotState | null {
  const agent = historyAgentKey(session.agent)
  const direct = index.liveByProvider
    .get(providerKey(agent, session.sessionId))
    ?.find((entry) => aiVaultStatusMatchesSessionHost(index.state, entry, session))
  if (direct) {
    return agentRowDisplayDotState({ state: direct.state, entry: direct })
  }
  const promptMatchedStates: AgentDotState[] = []
  for (const entry of index.liveWithoutProviderByAgent.get(agent) ?? []) {
    if (
      promptsMatchSession(session, entry) &&
      aiVaultStatusMatchesSessionHost(index.state, entry, session)
    ) {
      promptMatchedStates.push(agentRowDisplayDotState({ state: entry.state, entry }))
    }
  }
  return promptMatchedStates.length === 1 ? promptMatchedStates[0] : null
}

function canResumeInPane(entry: LiveEntry): boolean {
  return (
    !entry.resumeRetired &&
    !entry.restoredUnconfirmed &&
    entry.terminalResumeEligible !== false &&
    entry.executionHost !== 'shared'
  )
}

export type AiVaultResumablePaneCandidate = {
  target: AiVaultOriginalPaneTarget
  liveEntry: LiveEntry | null
}

/** Only exact provider-session IDs can suppress a launch. A completed note is passive history. */
export function listResumableAiVaultSessionPaneCandidatesInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession
): AiVaultResumablePaneCandidate[] {
  const key = providerKey(historyAgentKey(session.agent), session.sessionId)
  const candidates: AiVaultResumablePaneCandidate[] = []
  for (const entry of index.liveByProvider.get(key) ?? []) {
    if (entry.paneSleep || !canResumeInPane(entry)) {
      continue
    }
    const target = paneForSession(index, session, entry)
    if (target) {
      candidates.push({ target, liveEntry: entry })
    }
  }
  for (const record of index.sleepingByProvider.get(key) ?? []) {
    const current = index.state.agentStatusByPaneKey.get(record.paneKey)
    if (record.origin === 'live' || sweepTreatsAsFinished(record)) {
      continue
    }
    // A newer occupant takes precedence over the saved note for the same leaf.
    if (
      current
        ? !current.paneSleep ||
          !canResumeInPane(current) ||
          !current.agentType ||
          historyAgentKey(current.agentType) !== historyAgentKey(session.agent) ||
          (current.providerSession && current.providerSession.id !== session.sessionId)
        : index.state.agentConversationsByPaneKey[record.paneKey]?.providerSession
    ) {
      continue
    }
    const target = paneForSession(index, session, record)
    if (target) {
      candidates.push({ target, liveEntry: null })
    }
  }
  return candidates
}
