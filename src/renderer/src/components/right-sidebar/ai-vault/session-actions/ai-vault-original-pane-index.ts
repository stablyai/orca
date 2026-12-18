import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import { agentPaneConversationForEntry } from '@/store/slices/agent-status/conversation/agent-pane-conversation'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  promptsMatchSession,
  resolveOriginalPaneTarget,
  type OriginalPaneState,
  type AiVaultOriginalPaneTarget
} from './ai-vault-original-pane'
import { sweepTreatsAsFinished } from '@/lib/agent-session/resume/swept-sleep-record-settlement'
import { aiVaultPaneMatchesSessionHost } from './ai-vault-original-pane-tabs'

export type LiveEntry = NonNullable<NonNullable<ReturnType<AcceptedAgentStatuses['get']>>>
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
    if (
      state.agentStatusByPaneKey.get(conversation.paneKey) ||
      !agentPaneConversationForEntry(state, { ...conversation, agentType: conversation.agent })
    ) {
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
  state: OriginalPaneState
): () => AiVaultOriginalPaneIndex {
  let index: AiVaultOriginalPaneIndex | null = null
  return () => {
    index ??= buildAiVaultOriginalPaneIndex(state)
    return index
  }
}

export function findOriginalAiVaultSessionPaneInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession
): AiVaultOriginalPaneTarget | null {
  const agentKey = historyAgentKey(session.agent)
  const key = providerKey(agentKey, session.sessionId)
  const promptMatchedTargets: AiVaultOriginalPaneTarget[] = []
  const matchesSessionHost = (target: AiVaultOriginalPaneTarget): boolean =>
    aiVaultPaneMatchesSessionHost(index.state, target, session)

  const liveTarget = firstResolvedPaneTarget(
    index.state,
    index.liveByProvider.get(key),
    matchesSessionHost
  )
  if (liveTarget) {
    return liveTarget
  }
  for (const entry of index.liveWithoutProviderByAgent.get(agentKey) ?? []) {
    if (!promptsMatchSession(session, entry)) {
      continue
    }
    const target = resolveOriginalPaneTarget({
      state: index.state,
      paneKey: entry.paneKey,
      worktreeIdHint: entry.worktreeId,
      tabIdHint: entry.tabId
    })
    if (target && matchesSessionHost(target)) {
      promptMatchedTargets.push(target)
    }
  }
  for (const conversation of index.conversationsByProvider.get(key) ?? []) {
    const target = resolveOriginalPaneTarget({
      state: index.state,
      paneKey: conversation.paneKey,
      worktreeIdHint: conversation.worktreeId,
      tabIdHint: undefined
    })
    if (target && matchesSessionHost(target)) {
      return target
    }
  }
  for (const conversation of index.conversationsWithoutProviderByAgent.get(agentKey) ?? []) {
    if (!promptsMatchSession(session, conversation)) {
      continue
    }
    const target = resolveOriginalPaneTarget({
      state: index.state,
      paneKey: conversation.paneKey,
      worktreeIdHint: conversation.worktreeId,
      tabIdHint: undefined
    })
    if (target && matchesSessionHost(target)) {
      promptMatchedTargets.push(target)
    }
  }
  const sleepingTarget = firstResolvedPaneTarget(
    index.state,
    index.sleepingByProvider.get(key),
    matchesSessionHost
  )
  if (sleepingTarget) {
    return sleepingTarget
  }

  return promptMatchedTargets.length === 1 ? promptMatchedTargets[0] : null
}

export function findAiVaultSessionLiveStateInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession
): AgentDotState | null {
  const agentKey = historyAgentKey(session.agent)
  const direct = index.liveByProvider.get(providerKey(agentKey, session.sessionId))
  if (direct?.[0]) {
    return agentRowDisplayDotState({ state: direct[0].state, entry: direct[0] })
  }
  const promptMatchedStates: AgentDotState[] = []
  for (const entry of index.liveWithoutProviderByAgent.get(agentKey) ?? []) {
    if (promptsMatchSession(session, entry)) {
      promptMatchedStates.push(agentRowDisplayDotState({ state: entry.state, entry }))
    }
  }
  return promptMatchedStates.length === 1 ? promptMatchedStates[0] : null
}

export type AiVaultResumablePaneCandidate = {
  target: AiVaultOriginalPaneTarget
  /** The live row that proved the pane, or null when a waking sleep record did. */
  liveEntry: LiveEntry | null
}

/** A pane already holding this exact provider session, live or waking on focus; never passive history or a prompt guess. */
export function listResumableAiVaultSessionPaneCandidatesInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession
): AiVaultResumablePaneCandidate[] {
  const key = providerKey(historyAgentKey(session.agent), session.sessionId)
  const matchesSessionHost = (target: AiVaultOriginalPaneTarget): boolean =>
    aiVaultPaneMatchesSessionHost(index.state, target, session)
  const live = collectResolvedPanes(
    index.state,
    // A retired or sleeping status is a stopped agent; the sleep-record branch decides wake-on-focus.
    index.liveByProvider.get(key)?.filter((entry) => !entry.resumeRetired && !entry.paneSleep),
    matchesSessionHost
  ).map(({ entry, target }) => ({ target, liveEntry: entry }))
  const sleeping = collectResolvedPanes(
    index.state,
    // Finished notes and live checkpoints do not wake on focus; both would swallow a legitimate resume.
    index.sleepingByProvider
      .get(key)
      ?.filter((record) => !sweepTreatsAsFinished(record) && record.origin !== 'live'),
    matchesSessionHost
  ).map(({ target }) => ({ target, liveEntry: null }))
  return [...live, ...sleeping]
}

export function findResumableAiVaultSessionPaneCandidateInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession
): AiVaultResumablePaneCandidate | null {
  return listResumableAiVaultSessionPaneCandidatesInIndex(index, session)[0] ?? null
}

export function findResumableAiVaultSessionPaneInIndex(
  index: AiVaultOriginalPaneIndex,
  session: AiVaultSession
): AiVaultOriginalPaneTarget | null {
  return findResumableAiVaultSessionPaneCandidateInIndex(index, session)?.target ?? null
}

function firstResolvedPane<T extends LiveEntry | SleepingEntry>(
  state: OriginalPaneState,
  entries: readonly T[] | undefined,
  accepts: (target: AiVaultOriginalPaneTarget) => boolean = () => true
): { entry: T; target: AiVaultOriginalPaneTarget } | null {
  return collectResolvedPanes(state, entries, accepts)[0] ?? null
}

function collectResolvedPanes<T extends LiveEntry | SleepingEntry>(
  state: OriginalPaneState,
  entries: readonly T[] | undefined,
  accepts: (target: AiVaultOriginalPaneTarget) => boolean = () => true
): { entry: T; target: AiVaultOriginalPaneTarget }[] {
  const resolved: { entry: T; target: AiVaultOriginalPaneTarget }[] = []
  for (const entry of entries ?? []) {
    const target = resolveOriginalPaneTarget({
      state,
      paneKey: entry.paneKey,
      worktreeIdHint: entry.worktreeId,
      tabIdHint: entry.tabId
    })
    if (target && accepts(target)) {
      resolved.push({ entry, target })
    }
  }
  return resolved
}

function firstResolvedPaneTarget(
  state: OriginalPaneState,
  entries: readonly (LiveEntry | SleepingEntry)[] | undefined,
  accepts: (target: AiVaultOriginalPaneTarget) => boolean = () => true
): AiVaultOriginalPaneTarget | null {
  return firstResolvedPane(state, entries, accepts)?.target ?? null
}
