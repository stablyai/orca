// Finds a unique live same-bot continuation chat that took over from a deleted bot side chat.
import type { Bot } from '../../shared/bot-types'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  canonicalOrcaSessionId,
  createCanonicalOrcaSessionResolver
} from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botChatTakingMail } from '../runtime/rpc/methods/bots-chats'
import { isBotBackgroundRun } from './bot-background-run-records'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemRecord } from './bot-items-schema'
import {
  clipTitle,
  sideChatQuestionsLine,
  type SideChatOpenQuestion
} from './bot-side-chat-active-runs'

export type BotChatContinuationSuccessor = {
  chatId: OrcaSessionId
  title: string | null
}

/** Retargets chat-bound automations to a handoff successor chat or clears them to Home Chat. */
export async function retargetHandedOverAutomations(
  rt: OrcaRuntimeService,
  autos: ReturnType<NonNullable<OrcaRuntimeService['listAutomations']>>,
  homeOf: BotHomeOf,
  successor?: BotChatContinuationSuccessor | null
): Promise<void> {
  const targets = autos.filter((a) => Boolean(a.bot?.chat))
  if (!targets.length) {
    return
  }
  const botChat = successor
    ? { sessionId: successor.chatId, ...(successor.title ? { title: successor.title } : {}) }
    : undefined
  const home = homeOf === 'owner' ? undefined : homeOf.accountId
  const clearBotChat = home ? ({ home } as const) : true
  if (rt.updateAutomations) {
    const results = await rt
      .updateAutomations(
        targets.map((a) => ({
          id: a.id,
          updates: {
            ...(botChat ? { botChat } : { clearBotChat }),
            expectedBotChatSessionId: a.bot!.chat!.sessionId
          }
        }))
      )
      .catch((e: unknown) => {
        console.warn('[bots] retarget batch failed', e)
        return []
      })
    for (const r of results) {
      if ('error' in r) {
        console.warn('[bots] retarget failed', r.id, r.error)
      }
    }
    return
  }
  const latestById = rt.listAutomations
    ? new Map(rt.listAutomations().map((entry) => [entry.id, entry]))
    : null
  for (const a of targets) {
    const current = latestById ? latestById.get(a.id) : a
    if (
      a.bot?.chat &&
      current?.bot?.chat?.sessionId === a.bot.chat.sessionId &&
      rt.updateAutomation
    ) {
      let bot: typeof current.bot
      if (botChat) {
        bot = {
          ...current.bot,
          chat: {
            ...botChat,
            ...(current.bot.chat.homeIfGone ? { homeIfGone: true as const } : {}),
            ...(current.bot.chat.toConversation ? { toConversation: true as const } : {})
          }
        }
      } else {
        const { chat: _drop, ...rest } = current.bot
        bot = !rest.home && home ? { ...rest, home } : rest
      }
      await rt
        .updateAutomation(a.id, { bot })
        .catch((e: unknown) => console.warn('[bots] retarget failed', a.id, e))
    }
  }
}

export type BotContinuationItemRebindResult =
  | { ok: true; reboundCount: number }
  | { ok: false; error: unknown }

export type BotHandoverOpenItemsLookup = {
  store: BotItemsRemote | null
  items: BotItemRecord[]
  total: number
  failed: boolean
}

/** Reads open items for a bot chat while distinguishing lookup failures from empty results. */
export async function readHandoverOpenItems(
  rt: OrcaRuntimeService,
  botId: string,
  chatIds: readonly string[],
  limit: number
): Promise<BotHandoverOpenItemsLookup> {
  if (!rt.botItems?.existingStore) {
    return { store: null, items: [], total: 0, failed: false }
  }
  let store: BotItemsRemote | null = null
  try {
    store = (await rt.botItems.existingStore()) ?? null
  } catch (error) {
    console.warn('[bots] could not open items store during chat handover', error)
    return { store: null, items: [], total: 0, failed: true }
  }
  if (!store) {
    return { store: null, items: [], total: 0, failed: false }
  }
  try {
    const listed = await store.openInChats(botId, chatIds, limit)
    return { store, items: listed.items, total: listed.total, failed: false }
  } catch (error) {
    console.warn('[bots] could not read open items during chat handover', error)
    return { store, items: [], total: 0, failed: true }
  }
}

/** Rebinds open items from `fromChatIds` to `successor` and notifies watchers; preserves failures so callers can handle partial transfers and retry. */
export async function rebindItemsToContinuationSuccessor(
  rt: OrcaRuntimeService,
  store: BotItemsRemote | null | undefined,
  bot: Bot,
  fromChatIds: readonly string[],
  successor: BotChatContinuationSuccessor,
  rootOf: (id: string) => string
): Promise<BotContinuationItemRebindResult> {
  if (!store?.rebindChatItems) {
    return { ok: false, error: new Error('BotItemsRemote.rebindChatItems is unavailable') }
  }
  const source = rt.botItems?.chatSource
    ? rt.botItems.chatSource(bot, successor.chatId, rootOf, successor.title)
    : ({ kind: 'chat', title: successor.title } as const)
  try {
    const rebound = await store.rebindChatItems(bot.id, fromChatIds, {
      chatId: successor.chatId,
      source
    })
    if (rebound.length > 0) {
      rt.botItems?.changed?.(rebound)
      void rt.botItems?.sendOwedMail?.().catch((error: unknown) => {
        console.warn('[bots] could not drain owed item mail after rebind', error)
      })
    }
    return { ok: true, reboundCount: rebound.length }
  } catch (error) {
    console.warn('[bots] could not rebind items to handoff successor', error)
    return { ok: false, error }
  }
}

/** Builds the subject, body, and JSON payload for a side-chat handover notice. */
export function buildSideChatHandoverNotice(input: {
  botId: string
  chatId: string
  chatTitle: string | null | undefined
  reason: 'deleted' | 'closed' | 'replaced'
  successor: boolean
  itemsRebindFailed: boolean
  items: readonly BotItemRecord[]
  totalItems: number
  runIds: readonly string[]
  workers: readonly { id: string; title: string | null }[]
  activeAutos: readonly { id: string; name?: string | null }[]
  questions?: readonly SideChatOpenQuestion[]
}): { subject: string; body: string; payload: string } {
  const { botId, chatId, chatTitle, reason, successor, itemsRebindFailed, items, totalItems } =
    input
  const isRep = reason === 'replaced'
  const runIds = [...input.runIds].sort()
  const title = clipTitle(chatTitle)
  const label = title ? `"${title}" (chat:${chatId})` : `chat:${chatId}`
  const extra = totalItems > items.length ? ` (+${totalItems - items.length} more)` : ''
  const fmtItem = (x: BotItemRecord) => {
    const itemTitle = clipTitle(x.title)
    return `#${x.number}${itemTitle ? ` "${itemTitle}"` : ''} (${x.status === 'working' ? 'in progress' : x.status.replace('_', ' ')})`
  }
  const fmtWorker = (w: { id: string; title: string | null }) =>
    w.title ? `dispatch:${w.id} ("${w.title}")` : `dispatch:${w.id}`
  const wLine = input.workers.length
    ? `Active workers: ${input.workers.map(fmtWorker).join(', ')}.`
    : runIds.length
      ? `Handed over ${runIds.length} active ${runIds.length === 1 ? 'Run' : 'Runs'} with pending worker mail or questions.`
      : ''
  const lead = isRep
    ? `Your previous Home Chat (${label}) was replaced. Its active orchestration Runs and chat-bound waits were handed over here.`
    : !successor
      ? `Side chat ${label} was ${reason}. Orca handed its custody over to Home Chat, so worker reports, item mail, and linked waits now route here.`
      : itemsRebindFailed
        ? `Side chat ${label} was deleted. Orca handed its active Runs and waits over to this chat, but could not move its open items automatically; run \`orca bot item set <id> --chat here\` for any item you want routed here.`
        : `Side chat ${label} was deleted. Orca handed its custody over to this chat, so open items, worker reports, item mail, and linked waits now route here.`
  const aLine = input.activeAutos.length
    ? `Active waits/automations routed here: ${input.activeAutos.map((a) => `"${clipTitle(a.name) ?? a.id}"`).join(', ')}.`
    : ''
  const iLine = items.length ? `Open items: ${items.map(fmtItem).join(', ')}${extra}.` : ''
  const questions = input.questions ?? []
  const qLine = sideChatQuestionsLine(questions)
  const subjectTitle = clipTitle(chatTitle, 50)
  const subject = isRep
    ? 'Inherited active work from replaced Home Chat'
    : `Side chat ${subjectTitle ? `"${subjectTitle}"` : chatId.slice(0, 8)} ${reason === 'deleted' ? 'was deleted' : 'closed'}`
  const payload = JSON.stringify({
    sideChatHandover: chatId,
    botId,
    reason,
    runIds,
    dispatchIds: input.workers.map((w) => w.id),
    itemNumbers: items.map((i) => i.number).sort((a, b) => a - b),
    ...(itemsRebindFailed ? { itemsRebindFailed: true } : {}),
    automationIds: input.activeAutos.map((a) => a.id),
    questionMessageIds: questions.map((q) => q.id)
  })
  return { subject, body: [lead, iLine, wLine, aLine, qLine].filter(Boolean).join('\n'), payload }
}

/** Returns the single reachable same-bot continuation chat of `deletedSessionIds`, or null when 0 or >1 exist. */
export async function findUniqueBotContinuationSuccessor(
  rt: OrcaRuntimeService,
  bot: Bot,
  deletedSessionIds: ReadonlySet<string>
): Promise<BotChatContinuationSuccessor | null> {
  const store = readAgentSessionRecordStore()
  if (!store || deletedSessionIds.size === 0) {
    return null
  }
  const resolve = createCanonicalOrcaSessionResolver(store)
  const rootOf = (id: string) => (isOrcaSessionId(id) ? resolve(id) : id)
  const candidates = new Set<string>()
  for (const record of store.listRecords()) {
    const sourceId = record.continuedFrom?.sessionId
    if (!sourceId || !deletedSessionIds.has(sourceId)) {
      continue
    }
    if (
      !isOrcaSessionId(record.sessionId) ||
      deletedSessionIds.has(record.sessionId) ||
      isBotGroupMemberSession(record.sessionId) ||
      !botOfHomeWorkspace([bot], record.location.workspaceId) ||
      (rt.lookAround && isBotBackgroundRun(rt.lookAround, record))
    ) {
      continue
    }
    const chatId = rootOf(record.sessionId)
    if (!deletedSessionIds.has(chatId)) {
      candidates.add(chatId)
    }
  }
  if (candidates.size === 0) {
    return null
  }
  let match: BotChatContinuationSuccessor | null = null
  for (const chatId of candidates) {
    if (!isOrcaSessionId(chatId)) {
      continue
    }
    const live = await botChatTakingMail(rt, bot, chatId)
    if (!live) {
      continue
    }
    if (match) {
      return null
    }
    const canonical = canonicalOrcaSessionId(chatId)
    const title =
      rt.botItems?.chatTitleOf?.(canonical) ??
      store.getRecord(live.sessionId)?.conversationName ??
      store.getRecord(canonical)?.conversationName ??
      null
    match = { chatId: canonical, title }
  }
  return match
}
