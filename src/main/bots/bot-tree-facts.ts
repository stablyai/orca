// Each bot's chats and Dispatches for `bots.tree`, read from the chats tree and the orchestration rows.
import type { Bot } from '../../shared/bot-types'
import type { BotChatTreeWorker } from '../../shared/bots/bot-chat-tree'
import type { BotChatTreeDispatch } from '../../shared/bots/bot-chat-tree-model'
import type {
  BotTreeChat,
  BotTreeChoice,
  BotTreeDispatchIdentity
} from '../../shared/bots/bot-tree'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { DispatchCreatorLink } from '../runtime/orchestration/db/dispatch-context/dispatch-links-by-id'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readSharedBotChatTreeParts } from './bot-chat-tree-host'
import { lineageAncestors } from './bot-item-dispatch-facts'

export type BotTreeDispatch = BotTreeDispatchIdentity & {
  botId: string
  /** The root chat its creator chain leads to; null when it names none. */
  chatId: string | null
  note?: BotChatTreeWorker['note']
  creatorSessionId: string | null
  creatorPaneKey: string | null
  worktreeId: string | null
  title: string | null
  taskId: string | null
  failed: boolean
  settledAt: number | null
  /** Set when a paired server owns the worker. */
  serverEnvironmentId: string | null
  hostEnvironmentId: string | null
  agent: string | null
}

export type BotFacts = {
  bot: Bot
  chats: Map<string, BotTreeChat>
  dispatches: BotTreeDispatch[]
  handed: { chatId: string; row: BotChatTreeWorker }[]
  rootOf: (sessionId: string) => string
}

export function choice(
  agent: string | null | undefined,
  model: string | null | undefined,
  effort: string | null | undefined
): BotTreeChoice {
  return { agent: agent ?? null, model: model ?? null, effort: effort ?? null }
}

export function sessionChoice(sessionId: string | null): BotTreeChoice {
  const record = sessionId ? readAgentSessionRecordStore()?.getRecord(sessionId) : null
  return choice(record?.provider, record?.options?.model, record?.options?.effort)
}

/** A creator chat this bot does not list, as another bot's; null once it is deleted or unknown. */
export function unlistedChat(chatId: string): BotTreeChat | null {
  const found = resolveLineageRunningSession(readAgentSessionRecordStore(), chatId)
  const deleted = getStructuredAgentSessionHost()?.deps.store.deletedChats.hasSession(chatId)
  if (found.kind === 'unverifiable' || deleted) {
    return null
  }
  return {
    chatId,
    title: found.record.conversationName?.trim() || 'Untitled',
    origin: 'other',
    state: 'not-listed',
    lastActiveAt: 0,
    ...sessionChoice(chatId),
    itemIds: [],
    workers: [],
    finishedHidden: 0,
    problems: []
  }
}

function epochMs(value: string | null | undefined): number {
  // SQLite's datetime('now') is UTC with no zone.
  const ms = value
    ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`)
    : Number.NaN
  return Number.isFinite(ms) ? ms : 0
}

export type Db = ReturnType<OrcaRuntimeService['getOrchestrationDb']>

export function linksById(db: Db, ids: readonly string[]) {
  return new Map(db.listDispatchLinksByIds(ids).map((link) => [link.id, link]))
}

export function toDispatch(
  db: Db,
  botId: string,
  rootOf: (sessionId: string) => string,
  id: string,
  link: DispatchCreatorLink | undefined,
  placed?: BotChatTreeDispatch
): BotTreeDispatch {
  const context = db.getDispatchContextById(id)
  const session = link?.assigneeOrcaSessionId ?? placed?.workerSessionId ?? null
  const settled = placed ? placed.settled : !['pending', 'dispatched'].includes(link?.status ?? '')
  return {
    botId,
    id,
    chainRootId: lineageAncestors(db, id).at(-1) ?? id,
    sessionId: session ? rootOf(session) : null,
    paneKey: link?.assigneePaneKey ?? null,
    createdAt: epochMs(context?.created_at) || (placed?.at ?? link?.at ?? 0),
    settled,
    chatId: null,
    creatorSessionId: link?.creatorOrcaSessionId ? rootOf(link.creatorOrcaSessionId) : null,
    creatorPaneKey: link?.creatorPaneKey ?? null,
    worktreeId: placed?.worktreeId ?? link?.worktreeId ?? null,
    title: placed?.title ?? link?.title ?? null,
    taskId: context?.task_id ?? null,
    failed: placed ? placed.failed : link?.status === 'failed',
    settledAt: placed
      ? placed.settled && !placed.undated
        ? placed.at
        : null
      : settled && link?.completedAtKnown
        ? link.at
        : null,
    serverEnvironmentId: placed?.serverEnvironmentId ?? link?.serverEnvironmentId ?? null,
    hostEnvironmentId: placed?.hostEnvironmentId ?? link?.workerHostEnvironmentId ?? null,
    agent: placed?.agent ?? link?.serverAgent ?? null
  }
}

export async function readBotFacts(runtime: OrcaRuntimeService, bot: Bot): Promise<BotFacts> {
  const parts = await readSharedBotChatTreeParts(runtime, { botId: bot.id })
  const db = runtime.getOrchestrationDb()
  const { rootOf } = parts
  const chats = new Map<string, BotTreeChat>()
  const handed: BotFacts['handed'] = []
  for (const chat of parts.tree.chats) {
    chats.set(chat.chatId, {
      chatId: chat.chatId,
      ...(chat.liveSessionId ? { liveSessionId: chat.liveSessionId } : {}),
      title: chat.title,
      origin: chat.origin,
      state: chat.closed ? 'closed' : chat.live,
      lastActiveAt: chat.lastActiveAt,
      ...sessionChoice(chat.liveSessionId ?? chat.chatId),
      itemIds: [],
      workers: [],
      finishedHidden: 0,
      problems: []
    })
    for (const row of [...chat.running, ...chat.finished]) {
      if (!row.dispatchId) {
        handed.push({ chatId: chat.chatId, row })
      }
    }
  }
  const links = linksById(
    db,
    parts.placed.map((entry) => entry.dispatch.id)
  )
  const dispatches = parts.placed.map(({ dispatch, note }): BotTreeDispatch => ({
    ...toDispatch(db, bot.id, rootOf, dispatch.id, links.get(dispatch.id), dispatch),
    chatId: dispatch.chatId,
    ...(note ? { note } : {})
  }))
  return { bot, chats, dispatches, handed, rootOf }
}
