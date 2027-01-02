// Activity as an inbox (app rail on): it lists what is addressed to you, requests only you can move and
// outcomes, read or not, until you clear them; never work that is merely running. Live progress stays on workspace cards.
import type { AppState } from '@/store/types'
import { readWebChatMark } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { agentAttentionTurnAt } from '#shared/agent-status/presentation/agent-turn-unread'
import type { Bot } from '#shared/bot-types'
import { migrationUnsupportedToAgentStatusEntry } from '#shared/agent-status/presentation/migration-unsupported-agent-entry'
import {
  readBotHostIds,
  readBotHostListed,
  readBotHostState,
  readBotItemsNeedingOwner,
  readBotNeedsYouOthersLast,
  readBots,
  readHostBots,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { reportingAgentOrchestration } from '@/runtime/agent-orchestration/visible-agent-orchestration'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import { readBotItemsSeen, subscribeBotItemsSeen } from '@/lib/bot-items-seen'
import {
  freshActivityLiveAgentState,
  isHistoricalActivityState
} from '../events/activity-event-state'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import { newestActivityHistoryEntries } from '../events/activity-pane-events'
import { agentVerdictDisplayMark } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { ActivityEvent, AgentPaneThread } from '../threads/activity-thread-types'

const ASK_STATUSES: ReadonlySet<string> = new Set(['waiting', 'blocked', 'permission'])
const OUTCOME_STATUSES: ReadonlySet<string> = new Set(['done', 'failed', 'unconfirmed'])

type ActivityInboxKind = 'ask' | 'outcome'

/** Only the most recent completion owns lastCompletedAssistantMessage. The working event can itself be unread. */
export function unreadInboxReply(thread: AgentPaneThread): ActivityEvent | undefined {
  if (!thread.unread || !thread.currentAgentState) {
    return undefined
  }
  const status = activityThreadStatusId(thread)
  if (status !== 'working' && status !== 'monitoring') {
    return undefined
  }
  const reply = thread.events.find((event) => event.state === 'done')
  return reply?.unread && agentVerdictDisplayMark(reply.entry) !== 'interrupted' ? reply : undefined
}

export function activityInboxKind(thread: AgentPaneThread): ActivityInboxKind | null {
  if (isChildWorkerThread(thread)) {
    return null
  }
  if (thread.migrationUnsupportedPtyId !== undefined) {
    return 'ask'
  }
  const status = activityThreadStatusId(thread)
  if (ASK_STATUSES.has(status)) {
    // A wait whose agent went quiet stays listed once read, like any read row, until you clear it.
    return 'ask'
  }
  return OUTCOME_STATUSES.has(status) || unreadInboxReply(thread) ? 'outcome' : null
}

/**
 * An agent blocked on you right now (a live question or permission ask, or a pane that must be restarted): a to-do,
 * like an access request. It stays listed, and lights the dot, until it is answered, read or not; Mark all read
 * leaves it alone. Only a wait whose agent went quiet is news that leaves once read.
 */
export function isActivityInboxToDo(thread: AgentPaneThread): boolean {
  if (thread.migrationUnsupportedPtyId !== undefined) {
    return !isChildWorkerThread(thread)
  }
  return (
    activityInboxKind(thread) === 'ask' &&
    (thread.currentAgentState === 'waiting' || thread.currentAgentState === 'blocked')
  )
}

/** A dispatched worker reports to its coordinator, not to you; its coordinator's row speaks for it. */
function isChildWorkerEntry(
  entry: Pick<AgentStatusEntry, 'orchestration'> | null | undefined
): boolean {
  return entry?.orchestration !== undefined
}

function isChildWorkerThread(thread: AgentPaneThread): boolean {
  return (
    isChildWorkerEntry(thread.currentAgentEntry) ||
    isChildWorkerEntry(thread.paneEntry) ||
    isChildWorkerEntry(thread.latestEvent?.entry)
  )
}

/**
 * Whether one pane lights the dot, by the same rules the list's status and `activityInboxKind` use, so the dot
 * never lights for a row the list leaves out (or misses one it lists).
 */
// 'failed' is an outcome the list keeps even for a bot: a failure is something only you can fix.
function paneAttention(
  entry: AgentStatusEntry,
  mutedAt: number,
  now: number
): ActivityInboxKind | 'failed' | null {
  const unread = entry.sessionBoundary !== true && mutedAt < agentAttentionTurnAt(entry)
  const mark = agentVerdictDisplayMark(entry)
  const live = freshActivityLiveAgentState(entry, now)
  // A failed main agent outranks its still-live row: the list shows it as a Failed outcome.
  if (mark === 'failed') {
    return unread && (live !== null || isHistoricalActivityState(entry.state)) ? 'failed' : null
  }
  if (live === 'waiting' || live === 'blocked') {
    // An agent blocked on you is a to-do: it lights the dot until it is answered, read or not.
    return 'ask'
  }
  if ((live === 'working' || live === 'monitoring') && entry.stateHistory.length > 0) {
    const reply = newestActivityHistoryEntries(entry.stateHistory).find(
      (row) => row.state === 'done'
    )
    if (!reply || mutedAt >= (reply.attentionTurnAt ?? reply.startedAt)) {
      return null
    }
    const verdict = agentVerdictDisplayMark(reply)
    return verdict === 'interrupted' ? null : verdict === 'failed' ? 'failed' : 'outcome'
  }
  // A cancelled or replaced turn shows as Interrupted, which the list never lists.
  if (entry.state === 'done' && mark === 'interrupted') {
    return null
  }
  if (!isHistoricalActivityState(entry.state) || !unread) {
    return null
  }
  return entry.state === 'done' ? 'outcome' : 'ask'
}

type AgentAttentionSource = Pick<
  AppState,
  | 'agentStatusByPaneKey'
  | 'migrationUnsupportedByPtyId'
  | 'acknowledgedAgentsByPaneKey'
  | 'activityClearedAtByPaneKey'
> &
  Partial<Pick<AppState, 'ptyIdsByTabId' | 'runtimeAgentOrchestrationByPaneKey'>>

/**
 * Whether any agent waits on you or has an outcome you haven't read; stops at the first. `isBotRow` says
 * whether a row's workspace is a bot's: a bot's finished turns are not listed, so they don't light the dot.
 * `isOrphanedRow` mirrors the list's deleted-checkout filter for settled chats; `isDeletedCheckout` says whether
 * a workspace is gone, where a clear also hides a live ask.
 */
export function hasActivityInboxAgentAttention(
  source: AgentAttentionSource,
  now: number,
  isBotRow: ((worktreeId: string, entry: AgentStatusEntry) => boolean) | null = null,
  isOrphanedRow: ((worktreeId: string, entry: AgentStatusEntry) => boolean) | null = null,
  isDeletedCheckout: ((worktreeId: string) => boolean) | null = null
): boolean {
  const { projection } = source.agentStatusByPaneKey
  const runtimeOrchestration =
    source.runtimeAgentOrchestrationByPaneKey &&
    reportingAgentOrchestration(source.runtimeAgentOrchestrationByPaneKey)
  // The list keeps a cleared ask of a live workspace, so only a deleted one's clear turns the dot off.
  const isClearedOrphanAsk = (worktreeId: string, paneKey: string, startedAt: number): boolean =>
    startedAt <= (readWebChatMark(source, 'activityClearedAtByPaneKey', paneKey) ?? 0) &&
    isDeletedCheckout?.(worktreeId) === true
  for (const unsupported of Object.values(source.migrationUnsupportedByPtyId)) {
    // Only a pane with a workspace row has an Activity row to show it; child workers are never listed.
    const blocked = migrationUnsupportedToAgentStatusEntry(unsupported)
    const paneKey = blocked?.paneKey
    const worktreeId = paneKey && projection.rowWorktree(paneKey)
    if (
      paneKey &&
      worktreeId &&
      !isClearedOrphanAsk(worktreeId, paneKey, blocked.stateStartedAt) &&
      !isChildWorkerEntry(source.agentStatusByPaneKey.get(paneKey)) &&
      runtimeOrchestration?.[paneKey] === undefined
    ) {
      return true
    }
  }
  for (const [paneKey, entry] of source.agentStatusByPaneKey.entries()) {
    // Panes with no workspace row have no Activity row to clear; child workers are never listed.
    const worktreeId = projection.rowWorktree(paneKey)
    if (!worktreeId || isChildWorkerEntry(entry) || runtimeOrchestration?.[paneKey] !== undefined) {
      continue
    }
    const clearedAt = readWebChatMark(source, 'activityClearedAtByPaneKey', paneKey) ?? 0
    const mutedAt = Math.max(source.acknowledgedAgentsByPaneKey[paneKey] ?? 0, clearedAt)
    const kind = paneAttention(entry, mutedAt, now)
    // The bot and orphan checks run only for a pane that would otherwise light the dot, so they cost nothing per heartbeat.
    if (kind === 'ask' && !isClearedOrphanAsk(worktreeId, paneKey, entry.stateStartedAt)) {
      return true
    }
    if (
      (kind === 'failed' || (kind === 'outcome' && !isBotRow?.(worktreeId, entry))) &&
      !isOrphanedRow?.(worktreeId, entry)
    ) {
      return true
    }
  }
  return false
}

/** Subscribes to both the bot catalog (counts and host seen marks) and this window's own seen marks. */
export function subscribeToBotsAndSeen(listener: () => void): () => void {
  const unsubscribeBots = subscribeToBotChanges(listener)
  const unsubscribeSeen = subscribeBotItemsSeen(listener)
  return () => {
    unsubscribeBots()
    unsubscribeSeen()
  }
}

export type ActivityInboxBot = { bot: Bot; count: number }

// A paused bot shows nothing on its own row either; an offline host's counts are stale.
function botNeedsYou(bot: Bot): number {
  if (bot.paused || readBotHostState(bot.hostId) !== 'live') {
    return 0
  }
  return readBotItemsNeedingOwner(bot) ?? 0
}

/** Bots with tasks needing you, from counts the bot list already holds (no fetch). */
export function readActivityInboxBots(botsEnabled: boolean): ActivityInboxBot[] {
  const result: ActivityInboxBot[] = []
  if (!botsEnabled) {
    return result
  }
  for (const bot of readBots()) {
    const count = botNeedsYou(bot)
    if (count > 0) {
      result.push({ bot, count })
    }
  }
  return result
}

/** The counted bots' `botRefKey`s as one primitive, so a store selector can key on it. */
export function readActivityInboxBotKeys(botsEnabled: boolean): string {
  return readActivityInboxBots(botsEnabled)
    .map(({ bot }) => botRefKey(bot))
    .join('\u0001')
}

/**
 * Whether the bot's live host has read its list and no longer lists the bot. Not a paused bot, a bot with no
 * Needs you count (which excludes snoozed items), nor an offline or unlisted host's: those come back.
 * Nor any bot of an empty list, which a host without its store answers, unless `emptyDrops`.
 */
export function isBotDroppedByLiveHost(hostId: string, botId: string, emptyDrops = false): boolean {
  const host = readBotHostIds().find((id) => id === hostId)
  if (host === undefined || readBotHostState(host) !== 'live' || !readBotHostListed(host)) {
    return false
  }
  const bots = readHostBots(host)
  return (emptyDrops || bots.length > 0) && !bots.some((bot) => bot.id === botId)
}

/** Whether none of the bot's items need you; false while its host is offline or unlisted, or the bot is paused. */
export function isBotDoneNeedingYou({ hostId, id }: Pick<Bot, 'hostId' | 'id'>): boolean {
  const bot = readHostBots(hostId).find((candidate) => candidate.id === id)
  return (
    bot !== undefined &&
    !bot.paused &&
    readBotHostState(hostId) === 'live' &&
    readBotHostListed(hostId) &&
    readBotItemsNeedingOwner(bot) === 0
  )
}

/**
 * Whether the bot's Needs you holds something new to you: an item someone else moved after your own seen mark
 * on the bot, as the host keeps it for you. From what the bot list holds; no item read.
 * An older host can't say what is new, so its items stay to-dos until they're answered.
 */
function botHasNewNeedingYou(bot: Bot): boolean {
  if (botNeedsYou(bot) === 0) {
    return false
  }
  const othersLast = readBotNeedsYouOthersLast(bot)
  return othersLast === null || othersLast > readBotItemsSeen(bot)
}

/** Whether some bot's Needs you holds something new to you. */
export function hasActivityInboxBotAttention(botsEnabled: boolean): boolean {
  return botsEnabled && readBots().some(botHasNewNeedingYou)
}

/**
 * A request you can still answer: its host is live (the store keeps a disconnected host's), its bot is one this
 * window lists (as the request toast requires), and it hasn't expired. A request is a to-do, not news: it stays
 * listed, and lights the dot, until it is decided or expires.
 */
export function isLiveAccessRequest(request: HostAccessRequest, now: number = Date.now()): boolean {
  return (
    readBotHostState(request.hostId) === 'live' &&
    request.expiresAt > now &&
    readBots().some((bot) => bot.id === request.botId && bot.hostId === request.hostId)
  )
}

/** When the first of these requests expires, so a reader re-checks then; null for none. */
export function nextAccessRequestExpiry(
  requests: readonly HostAccessRequest[],
  now: number
): number | null {
  let next: number | null = null
  for (const request of requests) {
    if (request.expiresAt > now && (next === null || request.expiresAt < next)) {
      next = request.expiresAt
    }
  }
  return next
}
