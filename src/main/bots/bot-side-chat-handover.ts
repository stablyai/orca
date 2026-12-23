// Hands a closed, deleted, or replaced bot side chat's active Runs and waits back to Home Chat.
import { randomUUID } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { botHome, botHomeOfSession, type BotHomeOf } from '../../shared/bots/bot-home-of'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../runtime/orchestration/db/messages/message-orca-provenance'
import { handOverCoordinatorChatRuns } from '../runtime/orchestration/db/runs/run-coordinator-handover'
import { isBotBackgroundRun } from './bot-background-run-records'
import {
  buildSideChatHandoverNotice,
  findUniqueBotContinuationSuccessor,
  readHandoverOpenItems,
  rebindItemsToContinuationSuccessor,
  retargetHandedOverAutomations,
  type BotChatContinuationSuccessor
} from './bot-chat-continuation-successor'
import { botHomeOfChat } from './bot-conversation-acts-for'
import type { BotItemRecord } from './bot-items-schema'
import { botOfSession } from './bot-session-tabs'
import {
  readSideChatOpenQuestions,
  readSideChatRuns,
  type SideChatOpenQuestion,
  sideChatBoundAutomations,
  sideChatOwesNoRunsOrAutomations,
  unbindFinishedRuns,
  type SideChatRuns
} from './bot-side-chat-active-runs'

export { BOT_SIDE_CHAT_NOTICE_SENDER, sideChatBoundAutomations, sideChatOwesNoRunsOrAutomations }
const LIMIT = 10
const EMPTY = { handedOver: false, targetSessionId: null, notified: false } as const
const suppressed = new Map<string, number>()

const toOrcaId = (id: string | null | undefined): OrcaSessionId | null =>
  id && isOrcaSessionId(id) ? canonicalOrcaSessionId(id) : null
const rootOf = (id: string) => toOrcaId(id) ?? id

export const isBotHandoverSuppressed = (botId: string): boolean => suppressed.has(botId)
export async function withoutBotHandover<T>(botId: string, fn: () => Promise<T>): Promise<T> {
  suppressed.set(botId, (suppressed.get(botId) ?? 0) + 1)
  try {
    return await fn()
  } finally {
    const n = (suppressed.get(botId) ?? 1) - 1
    void (n <= 0 ? suppressed.delete(botId) : suppressed.set(botId, n))
  }
}

export function prepareClosingBotSideChatHandover(
  host: StructuredAgentSessionHost,
  sessionId: string,
  rt?: Partial<OrcaRuntimeService>,
  skip?: boolean
): (() => Promise<unknown>) | null {
  const bot =
    !skip && rt?.bots && rt.getOrchestrationDb ? botOfSession(rt.bots, sessionId, host) : null
  const root = bot ? toOrcaId(sessionId) : null
  const isHome = Boolean(bot && root && botHomeOfSession(bot, root, rootOf) !== null)
  if (!bot || !root || isHome || suppressed.has(bot.id)) {
    return null
  }
  const rec = host.deps.store.getConversation(sessionId)
  if (rt?.lookAround && isBotBackgroundRun(rt.lookAround, rec ?? { sessionId })) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: production callers pass full runtime.
  const full = rt as OrcaRuntimeService
  const opts = {
    sessionIds: [sessionId],
    chatId: root,
    chatTitle: rec?.conversationName ?? null,
    reason: 'closed' as const
  }
  return () =>
    host.hasSession(sessionId) ||
    host.reads.agentStarting(sessionId) ||
    host.reads.startWindingDown(sessionId)
      ? Promise.resolve(EMPTY)
      : handOverBotChatToHome(full, bot, opts)
}

export type BotSideChatHandoverResult = {
  handedOver: boolean
  targetSessionId: OrcaSessionId | null
  notified: boolean
  itemsRebindFailed?: true
}

export async function handOverBotChatToHome(
  rt: OrcaRuntimeService,
  bot: Bot,
  input: {
    sessionIds: readonly string[]
    chatId?: string
    chatTitle?: string | null
    reason: 'deleted' | 'closed' | 'replaced'
    targetSessionId?: string
    homeOf?: BotHomeOf
  }
): Promise<BotSideChatHandoverResult> {
  try {
    const raw = input.chatId ? [...input.sessionIds, input.chatId] : input.sessionIds
    const fromIds = [
      ...new Set(raw.flatMap((id) => (isOrcaSessionId(id) ? [canonicalOrcaSessionId(id), id] : [])))
    ]
    const chatId = input.chatId ? rootOf(input.chatId) : (fromIds[0] ?? '')
    if (suppressed.has(bot.id) || !chatId) {
      return EMPTY
    }
    const { reason, chatTitle, targetSessionId: tgt } = input
    const isRep = reason === 'replaced'
    let db = rt.getExistingOrchestrationDb
      ? rt.getExistingOrchestrationDb()
      : rt.getOrchestrationDb()
    const matchIds = new Set<string>([...fromIds, chatId])
    const move = (to: OrcaSessionId) => {
      if (!db) {
        return false
      }
      const activeDb = db
      return (
        fromIds.filter((f) => f !== to && handOverCoordinatorChatRuns(activeDb, f, to)).length > 0
      )
    }
    const autosOf = () => sideChatBoundAutomations(rt.listAutomations?.() ?? [], bot.id, matchIds)
    const isHome = !isRep && reason !== 'deleted' && botHomeOfSession(bot, chatId, rootOf) !== null
    let resolvedHome: BotHomeOf | undefined = input.homeOf
    const resolveHomeOf = (): BotHomeOf => {
      if (resolvedHome !== undefined) {
        return resolvedHome
      }
      resolvedHome =
        bot.shares?.length && 'listAutomationRuns' in rt && 'showAutomation' in rt
          ? botHomeOfChat(rt, bot, chatId)
          : 'owner'
      return resolvedHome
    }
    let target = toOrcaId(tgt)
    let successor: BotChatContinuationSuccessor | null = null
    let runs: SideChatRuns
    let handedOver = false
    let itemsRebindFailed = false
    let itemsReboundCount = 0
    let items: BotItemRecord[] = []
    let totalItems = 0
    let questions: SideChatOpenQuestion[] = []
    if (isRep && target) {
      runs = readSideChatRuns(db, fromIds)
      if (db) {
        unbindFinishedRuns(db, runs.finished, fromIds)
      }
      questions = readSideChatOpenQuestions(db, fromIds)
      handedOver = runs.runIds.length > 0 && move(target)
    } else {
      const chatIds = [...matchIds]
      const lookup = !isRep
        ? await readHandoverOpenItems(rt, bot.id, chatIds, LIMIT)
        : { store: null, items: [], total: 0, failed: false }
      if (suppressed.has(bot.id)) {
        return EMPTY
      }
      items = lookup.items
      totalItems = lookup.total
      runs = readSideChatRuns(db, fromIds, tgt !== undefined)
      const autos = autosOf()
      questions = readSideChatOpenQuestions(db, fromIds)
      if (tgt === undefined && reason === 'deleted') {
        successor = await findUniqueBotContinuationSuccessor(rt, bot, matchIds)
        if (suppressed.has(bot.id)) {
          return EMPTY
        }
      }
      const hasActiveWork =
        runs.runIds.length > 0 ||
        items.length > 0 ||
        questions.length > 0 ||
        Boolean(successor && lookup.failed) ||
        autos.some((a) => a.enabled)
      if (!hasActiveWork) {
        if (db && (isRep || !isHome)) {
          unbindFinishedRuns(db, runs.finished, fromIds)
        }
        const currentAutos = autosOf()
        if (currentAutos.length) {
          await retargetHandedOverAutomations(rt, currentAutos, resolveHomeOf(), successor)
        }
        return EMPTY
      }
      if (tgt === undefined) {
        if (successor) {
          target = successor.chatId
        } else {
          const homeOf = resolveHomeOf()
          const mod = await import('./bot-mail-chat')
          const ensured = await mod.botHomeMailSession(rt, bot, homeOf).catch(() => null)
          // Fall back to saved Home id so transient Home-open errors never strand SQLite custody.
          target = toOrcaId(ensured) ?? (isRep ? null : toOrcaId(botHome(bot, homeOf)))
        }
        db ??= rt.getExistingOrchestrationDb?.() ?? null
        runs = readSideChatRuns(db, fromIds, true)
        questions = readSideChatOpenQuestions(db, fromIds)
      }
      if (suppressed.has(bot.id)) {
        return EMPTY
      }
      if (db && (isRep || !isHome)) {
        unbindFinishedRuns(db, runs.finished, fromIds)
      }
      if (!target || (!isRep && rootOf(target) === chatId)) {
        const currentAutos = !target && (isRep || !isHome) ? autosOf() : []
        if (currentAutos.length) {
          await retargetHandedOverAutomations(rt, currentAutos, resolveHomeOf(), successor)
        }
        return { handedOver: false, targetSessionId: target, notified: false }
      }
      handedOver = runs.runIds.length > 0 && move(target)
      if (successor && (items.length > 0 || lookup.failed)) {
        const rebind = await rebindItemsToContinuationSuccessor(
          rt,
          lookup.store,
          bot,
          chatIds,
          successor,
          rootOf
        )
        itemsRebindFailed = !rebind.ok
        itemsReboundCount = rebind.ok ? rebind.reboundCount : 0
      }
    }
    const matched = autosOf()
    const activeAutos = matched.filter((a) => a.enabled)
    const to = formatOrcaSessionAddress(target)
    const dedupeThread = `side-chat-handover:${to}:${chatId}${itemsRebindFailed ? ':partial' : ''}`
    const sentSql = `SELECT 1 FROM messages INDEXED BY idx_thread WHERE thread_id = ? AND to_handle = ? AND from_handle = ? AND read = 0 LIMIT 1`
    let notified = false
    const hasNoticeWork = Boolean(
      runs.runIds.length ||
      items.length ||
      activeAutos.length ||
      questions.length ||
      itemsRebindFailed ||
      itemsReboundCount
    )
    if (hasNoticeWork) {
      db ??= rt.getOrchestrationDb()
    }
    if (
      db &&
      hasNoticeWork &&
      !db.db.prepare(sentSql).get(dedupeThread, to, BOT_SIDE_CHAT_NOTICE_SENDER)
    ) {
      try {
        const notice = buildSideChatHandoverNotice({
          botId: bot.id,
          chatId,
          chatTitle,
          reason,
          successor: Boolean(successor),
          itemsRebindFailed,
          items,
          totalItems,
          runIds: runs.runIds,
          workers: runs.workers,
          activeAutos,
          questions
        })
        db.insertMessage({
          id: `msg_sidehandover_${randomUUID()}`,
          from: BOT_SIDE_CHAT_NOTICE_SENDER,
          to,
          type: 'status',
          priority: 'normal',
          threadId: dedupeThread,
          ...notice,
          orcaAuthored: 'side-chat-notice'
        })
        rt.notifyMessageArrived?.(to, 'status')
        notified = true
      } catch (e) {
        console.warn('[bots] could not post side-chat handover notice', e)
      }
    }
    if (matched.length) {
      await retargetHandedOverAutomations(rt, matched, resolveHomeOf(), successor)
    }
    const result: BotSideChatHandoverResult = { handedOver, targetSessionId: target, notified }
    return itemsRebindFailed ? { ...result, itemsRebindFailed: true } : result
  } catch (e) {
    console.warn('[bots] could not hand over closed bot chat work to Home Chat', e)
    return EMPTY
  }
}
