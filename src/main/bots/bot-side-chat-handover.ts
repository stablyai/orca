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
  findUniqueBotContinuationSuccessor,
  rebindItemsToContinuationSuccessor,
  retargetHandedOverAutomations,
  type BotChatContinuationSuccessor
} from './bot-chat-continuation-successor'
import { botHomeOfChat } from './bot-conversation-acts-for'
import type { BotItemRecord } from './bot-items-schema'
import { botOfSession } from './bot-session-tabs'
import {
  readSideChatRuns,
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
const clip = (s: string | null | undefined, max = 80) => {
  const t = s?.replace(/\s+/g, ' ').trim()
  return !t ? null : t.length > max ? `${t.slice(0, max - 1)}…` : t
}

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
): Promise<{
  handedOver: boolean
  targetSessionId: OrcaSessionId | null
  notified: boolean
  itemsRebindFailed?: true
}> {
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
    let items: BotItemRecord[] = []
    let totalItems = 0
    if (isRep && target) {
      runs = readSideChatRuns(db, fromIds)
      if (db) {
        unbindFinishedRuns(db, runs.finished, fromIds)
      }
      handedOver = runs.runIds.length > 0 && move(target)
    } else {
      const store = !isRep ? await rt.botItems?.existingStore?.().catch(() => null) : null
      const chatIds = [...matchIds]
      const listed = await store?.openInChats(bot.id, chatIds, LIMIT).catch(() => null)
      if (suppressed.has(bot.id)) {
        return EMPTY
      }
      items = listed?.items ?? []
      totalItems = listed?.total ?? 0
      runs = readSideChatRuns(db, fromIds, tgt !== undefined)
      const autos = autosOf()
      if (tgt === undefined && reason === 'deleted') {
        successor = await findUniqueBotContinuationSuccessor(rt, bot, matchIds)
        if (suppressed.has(bot.id)) {
          return EMPTY
        }
      }
      if (!runs.runIds.length && !items.length && !autos.some((a) => a.enabled)) {
        if (db && (isRep || !isHome)) {
          unbindFinishedRuns(db, runs.finished, fromIds)
        }
        if (autos.length) {
          await retargetHandedOverAutomations(rt, autos, resolveHomeOf(), successor)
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
      }
      if (suppressed.has(bot.id)) {
        return EMPTY
      }
      if (db && (isRep || !isHome)) {
        unbindFinishedRuns(db, runs.finished, fromIds)
      }
      if (!target || (!isRep && rootOf(target) === chatId)) {
        if (!target && (isRep || !isHome) && autos.length) {
          await retargetHandedOverAutomations(rt, autos, resolveHomeOf(), successor)
        }
        return { handedOver: false, targetSessionId: target, notified: false }
      }
      handedOver = runs.runIds.length > 0 && move(target)
      if (successor && items.length > 0) {
        const rebind = await rebindItemsToContinuationSuccessor(
          rt,
          store,
          bot,
          chatIds,
          successor,
          rootOf
        )
        itemsRebindFailed = !rebind.ok
      }
    }
    const matched = autosOf()
    const activeAutos = matched.filter((a) => a.enabled)
    const to = formatOrcaSessionAddress(target)
    const dedupeThread = `side-chat-handover:${to}:${chatId}${itemsRebindFailed ? ':partial' : ''}`
    const sentSql = `SELECT 1 FROM messages INDEXED BY idx_thread WHERE thread_id = ? AND to_handle = ? AND from_handle = ? AND read = 0 LIMIT 1`
    let notified = false
    if (runs.runIds.length || items.length || activeAutos.length) {
      db ??= rt.getOrchestrationDb()
    }
    if (
      db &&
      (runs.runIds.length || items.length || activeAutos.length) &&
      !db.db.prepare(sentSql).get(dedupeThread, to, BOT_SIDE_CHAT_NOTICE_SENDER)
    ) {
      try {
        const runIds = [...runs.runIds].sort()
        const label = clip(chatTitle) ? `"${clip(chatTitle)}" (chat:${chatId})` : `chat:${chatId}`
        const extra = totalItems > items.length ? ` (+${totalItems - items.length} more)` : ''
        const fmtItem = (x: BotItemRecord) =>
          `#${x.number}${clip(x.title) ? ` "${clip(x.title)}"` : ''} (${x.status === 'working' ? 'in progress' : x.status.replace('_', ' ')})`
        const fmtWorker = (w: { id: string; title: string | null }) =>
          w.title ? `dispatch:${w.id} ("${w.title}")` : `dispatch:${w.id}`
        const wLine = runs.workers.length
          ? `Active workers: ${runs.workers.map(fmtWorker).join(', ')}.`
          : runs.runIds.length
            ? `Handed over ${runIds.length} active ${runIds.length === 1 ? 'Run' : 'Runs'} with pending worker mail or questions.`
            : ''
        const lead = isRep
          ? `Your previous Home Chat (${label}) was replaced. Its active orchestration Runs and chat-bound waits were handed over here.`
          : successor
            ? itemsRebindFailed
              ? `Side chat ${label} was deleted. Orca handed its active Runs and waits over to this chat, but could not move its open items automatically; run \`orca bot item set <id> --chat here\` for any item you want routed here.`
              : `Side chat ${label} was deleted. Orca handed its custody over to this chat, so open items, worker reports, item mail, and linked waits now route here.`
            : `Side chat ${label} was ${reason}. Orca handed its custody over to Home Chat, so worker reports, item mail, and linked waits now route here.`
        const aLine = activeAutos.length
          ? `Active waits/automations routed here: ${activeAutos.map((a) => `"${clip(a.name) ?? a.id}"`).join(', ')}.`
          : ''
        const iLine = items.length ? `Open items: ${items.map(fmtItem).join(', ')}${extra}.` : ''
        const body = [lead, iLine, wLine, aLine].filter(Boolean).join('\n')
        const subject = isRep
          ? 'Inherited active work from replaced Home Chat'
          : `Side chat ${clip(chatTitle, 50) ? `"${clip(chatTitle, 50)}"` : chatId.slice(0, 8)} ${reason === 'deleted' ? 'was deleted' : 'closed'}`
        const payload = JSON.stringify({
          sideChatHandover: chatId,
          botId: bot.id,
          reason,
          runIds,
          dispatchIds: runs.workers.map((w) => w.id),
          itemNumbers: items.map((i) => i.number).sort((a, b) => a - b),
          ...(itemsRebindFailed ? { itemsRebindFailed: true } : {}),
          automationIds: activeAutos.map((a) => a.id)
        })
        db.insertMessage({
          id: `msg_sidehandover_${randomUUID()}`,
          from: BOT_SIDE_CHAT_NOTICE_SENDER,
          to,
          type: 'status',
          priority: 'normal',
          threadId: dedupeThread,
          subject,
          body,
          payload,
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
    return {
      handedOver,
      targetSessionId: target,
      notified,
      ...(itemsRebindFailed ? { itemsRebindFailed: true as const } : {})
    }
  } catch (e) {
    console.warn('[bots] could not hand over closed bot chat work to Home Chat', e)
    return EMPTY
  }
}
