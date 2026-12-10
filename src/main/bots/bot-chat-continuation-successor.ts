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
        targets.map((a) => ({ id: a.id, updates: botChat ? { botChat } : { clearBotChat } }))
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
  for (const a of targets) {
    if (a.bot?.chat && rt.updateAutomation) {
      let bot: typeof a.bot
      if (botChat) {
        bot = {
          ...a.bot,
          chat: {
            ...botChat,
            ...(a.bot.chat.homeIfGone ? { homeIfGone: true as const } : {}),
            ...(a.bot.chat.toConversation ? { toConversation: true as const } : {})
          }
        }
      } else {
        const { chat: _drop, ...rest } = a.bot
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
    }
    return { ok: true, reboundCount: rebound.length }
  } catch (error) {
    console.warn('[bots] could not rebind items to handoff successor', error)
    return { ok: false, error }
  }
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
