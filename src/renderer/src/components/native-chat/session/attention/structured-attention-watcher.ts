// Keeps each open chat's notification and read state in one place, with one completion listener per host.
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  provideAgentSubjectReadCapture,
  sameStructuredReadTarget,
  subscribeAgentSubjectReads,
  type AgentSubjectRead,
  type AgentSubjectReadIntent,
  type StructuredSubjectRead
} from '@/attention/agent-subject-read-actions'
import { findStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import { structuredAttentionReadObservation } from '#shared/agent-session/view/structured-attention-read-observation'
import { useAppStore } from '@/store'
import { alertsOnViewedPrompts } from '#shared/notifications/notification-source-gate'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionTurnCompletionFeed } from '@/runtime/native-chat/status/structured-agent-session-turn-completion-feed'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { acknowledgeStructuredAgentSessionAttention } from '@/runtime/native-chat/attention/structured-agent-session-attention-acknowledgment'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionAttentionEdge } from '#shared/agent-session/view/agent-session-attention'
import type { AgentSessionPromptAttention } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import {
  dispatchStructuredPromptAttention,
  dispatchStructuredTurnCompletionAttention
} from './structured-attention-dispatch'
import { isLaterCursor } from './structured-attention-cursor'
import {
  createRelayedPromptSettlement,
  type RelayedPromptSettlement
} from './relayed-prompt-settlement'

type WatchedHost = {
  owner: ExecutionHostId
  target: RuntimeClientTarget
  chats: number
  stop: () => void
}

type WatchedChat = {
  tab: StructuredTab
  paneKey: string
  host: WatchedHost
  round: number
  readFrontier?: StructuredSubjectRead
  /** Only a mark-read silences a prompt the user is viewing when focus suppression is off. */
  explicitFrontier?: StructuredSubjectRead
  /** Whether a prompt was handed over while focus suppression was off, so main may keep its banner. */
  mayKeepPromptBanner: boolean
  /** Where the newest edge this chat was handed sits in the journal: what lit its row. */
  surfaced?: AgentJournalCursor
  lastAttempt?: { observationKey: string; explicit: boolean }
  /** Remote chats only, from their first prompt. */
  relayed?: RelayedPromptSettlement
}

export type AttentionChat = { tab: StructuredTab; owner: ExecutionHostId | null }

export function createStructuredAttentionWatcher(): {
  update: (chats: readonly AttentionChat[]) => void
  stop: () => void
} {
  const watched = new Map<string, WatchedChat>()
  const paneKeys = new Map<string, WatchedChat>()
  const hosts = new Map<ExecutionHostId, WatchedHost>()
  let round = 0
  let stopReads: (() => void) | null = null

  const startReads = (): (() => void) => {
    const stopCapture = provideAgentSubjectReadCapture((paneKey, intent) => {
      const chat = paneKeys.get(paneKey)
      return chat ? captureRead(chat, intent) : null
    })
    const stopListening = subscribeAgentSubjectReads((_reads, readsBySubjectKey) =>
      acceptReads(paneKeys, readsBySubjectKey)
    )
    return () => {
      stopListening()
      stopCapture()
    }
  }
  const watchHost = (owner: ExecutionHostId): WatchedHost | null => {
    const existing = hosts.get(owner)
    if (existing) {
      return existing
    }
    const target = structuredAgentSessionTargetForHost(owner)
    if (!target) {
      return null
    }
    const feed = getStructuredAgentSessionTurnCompletionFeed(target)
    const releaseFeed = feed.activate()
    const stopListening = feed.subscribe((edge) => {
      const { sessionId } = edge.type === 'prompt' ? edge.prompt : edge.completion
      const chat = watched.get(sessionId)
      if (chat && chat.host === host) {
        acceptEdge(chat, edge)
      }
    })
    const releaseStatus =
      target.kind === 'environment'
        ? getStructuredAgentSessionStatusFeed(target).activate()
        : undefined
    const host: WatchedHost = {
      owner,
      target,
      chats: 0,
      stop: () => {
        releaseFeed()
        stopListening()
        releaseStatus?.()
      }
    }
    hosts.set(owner, host)
    return host
  }
  const drop = (chat: WatchedChat): void => {
    watched.delete(chat.tab.entityId)
    paneKeys.delete(chat.paneKey)
    chat.host.chats -= 1
    // A closed chat keeps no prompt banner its viewer held: no settle reaches it after this.
    if (chat.mayKeepPromptBanner) {
      void window.api?.notifications
        ?.structuredChatClosed?.(chat.paneKey)
        ?.catch((error: unknown) => {
          console.warn('[structured-session-attention] closed chat retirement failed', error)
        })
    }
    chat.relayed?.stop()
  }
  const update = (chats: readonly AttentionChat[]): void => {
    stopReads ??= startReads()
    round += 1
    const added: { tab: StructuredTab; owner: ExecutionHostId }[] = []
    for (const { tab, owner } of chats) {
      if (owner === null) {
        continue
      }
      const chat = watched.get(tab.entityId)
      if (chat && chat.tab.id === tab.id && chat.host.owner === owner) {
        chat.tab = tab
        chat.round = round
      } else {
        added.push({ tab, owner })
      }
    }
    for (const chat of watched.values()) {
      if (chat.round !== round) {
        drop(chat)
      }
    }
    for (const { tab, owner } of added) {
      const host = watchHost(owner)
      if (host) {
        host.chats += 1
        const paneKey = chatPaneKey(tab.entityId)
        const chat = { tab, paneKey, host, round, mayKeepPromptBanner: false }
        watched.set(tab.entityId, chat)
        paneKeys.set(paneKey, chat)
      }
    }
    for (const host of hosts.values()) {
      if (host.chats === 0) {
        hosts.delete(host.owner)
        host.stop()
      }
    }
  }
  return {
    update,
    stop: () => {
      update([])
      stopReads?.()
      stopReads = null
    }
  }
}

function captureRead(
  { tab, host, surfaced }: WatchedChat,
  intent: AgentSubjectReadIntent
): StructuredSubjectRead | null {
  const { target } = host
  const state = findStructuredAgentSessionReadOwner(tab.entityId, target)?.getSnapshot().state
  const viewed = state?.cursor
    ? { cursor: state.cursor, observationKey: structuredAttentionReadObservation(state) }
    : undefined
  // Marking the row read covers what lit it, even unmounted or hidden; never a later edge.
  const edge = intent === 'explicit' ? surfaced : undefined
  const boundary =
    edge && (!viewed || isLaterCursor(edge, viewed.cursor))
      ? {
          cursor: edge,
          observationKey: `${viewed?.observationKey ?? ''}|edge:${edge.epoch}:${edge.sequence}`
        }
      : viewed
  if (!boundary) {
    return null
  }
  return {
    target,
    sessionId: tab.entityId,
    observedCursor: { ...boundary.cursor },
    observationKey: boundary.observationKey,
    ...(intent === 'explicit' ? { intent } : {})
  }
}

function acceptReads(
  paneKeys: ReadonlyMap<string, WatchedChat>,
  readsBySubjectKey: ReadonlyMap<string, AgentSubjectRead>
): void {
  for (const [paneKey, { structured: read }] of readsBySubjectKey) {
    const chat = read && paneKeys.get(paneKey)
    if (
      !chat ||
      read.sessionId !== chat.tab.entityId ||
      !sameStructuredReadTarget(read.target, chat.host.target)
    ) {
      continue
    }
    try {
      acceptRead(chat, read)
    } catch (error) {
      // One chat's failure must not keep the others' alerts.
      console.warn('[agent-subject-read] retirement failed', error)
    }
  }
}

function acceptRead(chat: WatchedChat, read: StructuredSubjectRead): void {
  const { paneKey } = chat
  const { target } = chat.host
  chat.readFrontier = laterRead(chat.readFrontier, read)
  if (read.intent === 'explicit') {
    chat.explicitFrontier = laterRead(chat.explicitFrontier, read)
  }
  // A mark-read after a view of the same state still has a kept prompt banner to retire.
  if (
    read.observationKey === chat.lastAttempt?.observationKey &&
    (chat.lastAttempt.explicit || read.intent !== 'explicit' || !chat.mayKeepPromptBanner)
  ) {
    return
  }
  const attempt = { observationKey: read.observationKey, explicit: read.intent === 'explicit' }
  chat.lastAttempt = attempt
  void Promise.all([
    retireLocalNotifications(paneKey, read, target),
    acknowledgeStructuredAgentSessionAttention(target, read.sessionId, read.observedCursor)
  ]).then((results) => {
    // An older result cannot release a newer read when the prompt set repeats.
    if (chat.lastAttempt === attempt && results.some((succeeded) => !succeeded)) {
      chat.lastAttempt = undefined
    }
  })
}

async function retireLocalNotifications(
  paneKey: string,
  read: StructuredSubjectRead,
  target: RuntimeClientTarget
): Promise<boolean> {
  try {
    await window.api?.notifications?.dismiss?.(
      [],
      [paneKey],
      [
        {
          paneKey,
          sessionId: read.sessionId,
          observedCursor: read.observedCursor,
          ...(read.intent ? { intent: read.intent } : {}),
          ...(target.kind === 'environment'
            ? { executionHost: toRuntimeExecutionHostId(target.environmentId) }
            : {})
        }
      ]
    )
    return true
  } catch (error) {
    console.warn('[structured-session-attention] local retirement failed', error)
    return false
  }
}

function acceptEdge(chat: WatchedChat, edge: AgentSessionAttentionEdge): void {
  const { target } = chat.host
  const cursor = (edge.type === 'prompt' ? edge.prompt : edge.completion).journalCursor
  if (cursor && (!chat.surfaced || isLaterCursor(cursor, chat.surfaced))) {
    chat.surfaced = { ...cursor }
  }
  if (edge.type === 'completion') {
    dispatchStructuredTurnCompletionAttention(chat.tab, edge.completion, target)
    return
  }
  acceptPrompt(chat, edge.prompt, target)
}

function acceptPrompt(
  chat: WatchedChat,
  prompt: AgentSessionPromptAttention,
  target: RuntimeClientTarget
): void {
  if (target.kind === 'environment') {
    chat.relayed ??= createRelayedPromptSettlement(target, chat.tab.entityId)
    chat.relayed.owe(prompt)
  }
  if (alertsOnViewedPrompts(useAppStore.getState().settings?.notifications)) {
    chat.mayKeepPromptBanner = true
  }
  dispatchStructuredPromptAttention(chat.tab, prompt, target, () => ({
    latest: chat.readFrontier,
    explicit: chat.explicitFrontier
  }))
  // Its own resolution may already be mirrored; the relay above is already in main.
  chat.relayed?.settle()
}

function laterRead(
  previous: StructuredSubjectRead | undefined,
  read: StructuredSubjectRead
): StructuredSubjectRead {
  return !previous || isLaterCursor(read.observedCursor, previous.observedCursor)
    ? { ...read, observedCursor: { ...read.observedCursor } }
    : previous
}
