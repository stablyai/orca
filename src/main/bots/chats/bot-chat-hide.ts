// Hide/park idle bot side chats while keeping them live and reachable, and auto-resurface them
// whenever new turns, workers, mail, automations, or Needs you activity arrive.
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { structuredAgentSessionIdOfTab } from '#shared/agent-session/view/structured-agent-session-tab'
import type { Bot } from '#shared/bot-types'
import { botChatShouldResurface } from '#shared/bots/chats/bot-hidden-chats'
import type { BotChatHideOutcome } from '#shared/bots/chats/bot-chat-row'
import { botHomeOfSession } from '#shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  canonicalOrcaSessionId,
  createChatOrcaSessionIdResolver
} from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { structuredSessionMailReach } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import { chatLive } from '../chat-tree/bot-chat-tree-rows'
import { botChatLastActivityAt } from './bot-finished-chat-close'

const ACTIVE_REASON = 'Wait until this chat is idle to hide it.'
const WORKERS_REASON = 'Wait until its running workers finish to hide it.'

type HiddenChatResurfaceBots = Pick<
  RuntimeBotsPart,
  'records' | 'botChatTreeIndex' | 'notifyBotsChanged'
>

function canonicalizeChatIds(ids: readonly string[]): string[] {
  const store = readAgentSessionRecordStore()
  const out = new Set<string>()
  for (const id of ids) {
    if (!id) {
      continue
    }
    out.add(id)
    if (store && isOrcaSessionId(id)) {
      out.add(canonicalOrcaSessionId(id, store))
    }
  }
  return [...out]
}

function botHasHiddenChat(bot: Pick<Bot, 'hiddenChats'>, ids: readonly string[]): boolean {
  const hidden = bot.hiddenChats
  return Boolean(hidden && ids.some((id) => Object.hasOwn(hidden, id)))
}

function hasAnyHiddenOrPending(
  bots: Pick<RuntimeBotsPart, 'records'>,
  list: readonly Pick<Bot, 'hiddenChats'>[]
): boolean {
  return (
    bots.records.hasPendingChatHide() ||
    list.some((bot) => bot.hiddenChats && Object.keys(bot.hiddenChats).length > 0)
  )
}

/** Clears hidden marks (and invalidates any pending hides) for `chatIds` on `botId`. */
export function resurfaceHiddenBotChats(
  bots: Pick<RuntimeBotsPart, 'records' | 'notifyBotsChanged'>,
  botId: string,
  chatIds: readonly string[]
): void {
  if (chatIds.length === 0) {
    return
  }
  const candidates = canonicalizeChatIds(chatIds)
  const invalidated = bots.records.invalidatePendingChatHides(botId, candidates)
  const bot = bots.records.list().find((entry) => entry.id === botId)
  if (!invalidated && (!bot || !botHasHiddenChat(bot, candidates))) {
    return
  }
  void bots.records
    .clearHiddenChats(botId, candidates)
    .then((changed) => {
      if (changed) {
        bots.notifyBotsChanged({ botIds: [botId], kinds: ['chats'] })
      }
    })
    .catch((error: unknown) => console.warn('[bots] failed to resurface hidden chat:', error))
}

/** Resurfaces whichever bot owns a hidden or pending-hide chat matching `sessionId`. */
export function resurfaceHiddenBotChatForSession(
  bots: Pick<RuntimeBotsPart, 'records' | 'notifyBotsChanged'>,
  sessionId: string
): void {
  const list = bots.records.list()
  if (!sessionId || !hasAnyHiddenOrPending(bots, list)) {
    return
  }
  const candidates = canonicalizeChatIds([sessionId])
  for (const bot of list) {
    if (botHasHiddenChat(bot, candidates) || bots.records.hasPendingChatHide(bot.id, candidates)) {
      resurfaceHiddenBotChats(bots, bot.id, candidates)
    }
  }
}

/** Resurfaces a hidden bot chat when its chat pane enters an active or attention phase. */
export function resurfaceHiddenBotChatForPane(
  bots: Pick<RuntimeBotsPart, 'records' | 'notifyBotsChanged'>,
  paneKey: string
): void {
  if (!hasAnyHiddenOrPending(bots, bots.records.list())) {
    return
  }
  const tabId = parsePaneKey(paneKey)?.tabId
  const sessionId = tabId ? structuredAgentSessionIdOfTab(tabId) : null
  if (sessionId) {
    resurfaceHiddenBotChatForSession(bots, sessionId)
  }
}

/** Resurfaces a hidden bot chat when a worker Dispatch it started is created, updates, or settles. */
export function resurfaceHiddenBotChatForDispatch(
  bots: HiddenChatResurfaceBots,
  db: OrchestrationDb | null,
  dispatchId: string
): void {
  const list = bots.records.list()
  if (!dispatchId || !hasAnyHiddenOrPending(bots, list)) {
    return
  }
  const indexed = bots.botChatTreeIndex?.dispatchChatOwner(dispatchId)
  if (indexed) {
    resurfaceHiddenBotChats(bots, indexed.botId, [indexed.chatId])
    return
  }
  const row = db?.dispatches.getDispatchContextById(dispatchId)
  if (!row) {
    return
  }
  if (row.creator_orca_session_id) {
    resurfaceHiddenBotChatForSession(bots, row.creator_orca_session_id)
  } else if (row.creator_pane_key) {
    resurfaceHiddenBotChatForPane(bots, row.creator_pane_key)
  }
}

function hasRunningWorkersForChat(
  runtime: OrcaRuntimeService,
  botId: string,
  rootId: string,
  sessionIds: readonly string[]
): boolean {
  const indexed = runtime.parts.bots.botChatTreeIndex?.hasRunningDispatchForChat(botId, rootId)
  if (indexed !== undefined) {
    return indexed
  }
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (!db) {
    return false
  }
  // Walk nested worker Dispatches at every depth to match the indexed path when the index is cold.
  const seenDispatches = new Set<string>()
  const seenSessions = new Set(sessionIds)
  const seenPanes = new Set(sessionIds.map(chatPaneKey))
  let frontier = {
    orcaSessionIds: [...seenSessions],
    paneKeys: [...seenPanes]
  }
  while (frontier.orcaSessionIds.length > 0 || frontier.paneKeys.length > 0) {
    const nextSessions: string[] = []
    const nextPanes: string[] = []
    for (const link of db.dispatches.listDispatchLinksCreatedByAny(frontier)) {
      if (seenDispatches.has(link.id)) {
        continue
      }
      seenDispatches.add(link.id)
      if (
        link.status !== 'completed' &&
        link.status !== 'failed' &&
        link.status !== 'circuit_broken'
      ) {
        return true
      }
      // Reusing a worker does not transfer its nested dispatches to the later caller.
      if (link.reassigned) {
        continue
      }
      if (link.assigneeOrcaSessionId && !seenSessions.has(link.assigneeOrcaSessionId)) {
        seenSessions.add(link.assigneeOrcaSessionId)
        nextSessions.push(link.assigneeOrcaSessionId)
      }
      if (link.assigneePaneKey && !seenPanes.has(link.assigneePaneKey)) {
        seenPanes.add(link.assigneePaneKey)
        nextPanes.push(link.assigneePaneKey)
      }
    }
    frontier = { orcaSessionIds: nextSessions, paneKeys: nextPanes }
  }
  return false
}

/** Hides (parks) or unhides `chatId` on `bot`, keeping its session live and reachable for mail. */
export async function setBotChatHiddenOnRequest(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string,
  hidden: boolean
): Promise<BotChatHideOutcome> {
  const host = getStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  const resolved =
    store && isOrcaSessionId(chatId) ? resolveLineageRunningSession(store, chatId) : null
  if (
    !store ||
    resolved?.kind !== 'here' ||
    !isOrcaSessionId(resolved.sessionId) ||
    !botOfHomeWorkspace([bot], resolved.record.location.workspaceId) ||
    isBotBackgroundRun(runtime.parts.bots.lookAround, resolved.record)
  ) {
    return { chatId, title: null, status: 'refused', reason: `${bot.name} has no such chat here.` }
  }
  const { sessionId, record } = resolved
  const title = record.conversationName ?? null
  const rootId = canonicalOrcaSessionId(sessionId, store)
  const sessionIds = [...new Set([rootId, sessionId])]
  const refused = (reason: string): BotChatHideOutcome => ({
    chatId: rootId,
    title,
    status: 'refused',
    reason
  })
  if (!hidden) {
    const changed = await runtime.parts.bots.records.clearHiddenChats(bot.id, [
      ...new Set([...sessionIds, chatId])
    ])
    if (changed) {
      runtime.parts.bots.notifyBotsChanged({ botIds: [bot.id], kinds: ['chats'] })
      return { chatId: rootId, title, status: 'shown' }
    }
    return { chatId: rootId, title, status: 'already-shown' }
  }
  const token = runtime.parts.bots.records.beginChatHide(bot.id, sessionIds)
  try {
    const liveBot = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id)
    if (!liveBot) {
      return refused(`${bot.name} is no longer available.`)
    }
    if (botHomeOfSession(liveBot, rootId, createChatOrcaSessionIdResolver(store)) !== null) {
      return refused('It is a Home Chat.')
    }
    const db = runtime.parts.orchestration.getExistingOrchestrationDb()
    if (resolveStructuredWorkerIdentityForSession(sessionId, db)) {
      return refused('It is a worker.')
    }
    if (isBotGroupMemberSession(sessionId) || isBotGroupMemberSession(rootId)) {
      return refused('It belongs to a group chat.')
    }
    const rootRecord = store.getRecord(rootId) ?? record
    if (structuredSessionMailReach(store, rootRecord, db).kind === 'ended') {
      return refused('It is closed.')
    }
    const summary = host?.readStatusSummary(sessionId)
    if (
      summary?.status === 'working' ||
      summary?.status === 'attention' ||
      summary?.awaitsAnswer ||
      summary?.usageLimitContinue
    ) {
      return refused(ACTIVE_REASON)
    }
    const paneKey = chatPaneKey(sessionId)
    const statusRow = runtime.parts.host
      .getAgentStatusSnapshotFn?.()
      .find((row) => row.paneKey === paneKey)
    if (chatLive(statusRow).live !== 'idle') {
      return refused(ACTIVE_REASON)
    }
    if (hasRunningWorkersForChat(runtime, bot.id, rootId, sessionIds)) {
      return refused(WORKERS_REASON)
    }
    const turnDoneAt =
      statusRow?.state === 'done' && statusRow.stateStartedAt ? statusRow.stateStartedAt : 0
    const activityAt = Math.max(botChatLastActivityAt(record), record.updatedAt ?? 0, turnDoneAt)
    const hiddenAt = Math.max(Date.now(), activityAt)
    const outcome = await runtime.parts.bots.records.setHiddenChat(bot.id, rootId, hiddenAt, {
      token,
      chatIds: sessionIds,
      minHiddenAt: activityAt
    })
    if (outcome === 'cancelled') {
      return refused(ACTIVE_REASON)
    }
    if (outcome === 'missing') {
      return refused(`${bot.name} is no longer available.`)
    }
    if (outcome === 'unchanged') {
      return { chatId: rootId, title, status: 'already-hidden' }
    }
    runtime.parts.bots.notifyBotsChanged({ botIds: [bot.id], kinds: ['chats'] })
    return { chatId: rootId, title, status: 'hidden' }
  } finally {
    runtime.parts.bots.records.endChatHide(bot.id, sessionIds, token)
  }
}

export type ResurfacedHiddenChat = { chatId: string; hiddenAt: number }

/** Applies persisted hidden marks onto built tree chats and returns any chats whose activity
 *  exceeds their `hiddenAt` stamp so the host can durably clear those exact marks. */
export function applyHiddenMarksToBotChatTree<
  T extends Parameters<typeof botChatShouldResurface>[0] & { chatId: string; hidden?: true }
>(
  chats: readonly T[],
  hiddenChats: Readonly<Record<string, number>> | undefined
): { chats: T[]; resurfaced: ResurfacedHiddenChat[] } {
  if (!hiddenChats || Object.keys(hiddenChats).length === 0) {
    return { chats: [...chats], resurfaced: [] }
  }
  const resurfaced: ResurfacedHiddenChat[] = []
  let changed = false
  const next = chats.map((chat) => {
    const hiddenAt = hiddenChats[chat.chatId]
    if (hiddenAt === undefined) {
      return chat
    }
    if (botChatShouldResurface(chat, hiddenAt)) {
      resurfaced.push({ chatId: chat.chatId, hiddenAt })
      return chat
    }
    changed = true
    return { ...chat, hidden: true as const }
  })
  return { chats: changed ? next : [...chats], resurfaced }
}
