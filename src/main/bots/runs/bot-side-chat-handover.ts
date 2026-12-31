// Hands a closed, deleted, or replaced bot side chat's active Runs and waits back to Home Chat.
import { randomUUID } from 'node:crypto'
import type { Automation } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import {
  botHome,
  botHomeKey,
  botHomeOfSession,
  type BotHomeOf
} from '#shared/bots/chats/bot-home-of'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../../runtime/orchestration/db/messages/message-orca-provenance'
import { handOverCoordinatorChatRuns } from '../../runtime/orchestration/db/runs/run-coordinator-handover'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import { botHomeOfChat } from '../access/bot-conversation-acts-for'
import { chatPersonOf } from '../team-share/chat-tab-person'
import { botChatMailReachNow } from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotItemRecord } from '../items/bot-items-schema'
import { botOfSession } from '../chats/bot-session-tabs'
import {
  clipTitle,
  readSideChatOpenQuestions,
  readSideChatRuns,
  type SideChatNoticeWork,
  type SideChatOpenQuestion,
  sideChatBoundAutomations,
  sideChatOwesNoRunsOrAutomations,
  sideChatQuestionsLine,
  sideChatRunsLine,
  unbindFinishedRuns,
  unreadNoticesCover,
  type SideChatRuns
} from './bot-side-chat-active-runs'
import { readRequestsLine, type ReadBotRequest } from '../requests/bot-replaced-home-requests'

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

/** Without bots there is no handover; with them it needs the whole runtime. */
export type ClosingBotSideChatRuntime = OrcaRuntimeService | { parts?: { bots?: undefined } }

const runsBots = (rt: ClosingBotSideChatRuntime | undefined): rt is OrcaRuntimeService =>
  Boolean(rt?.parts?.bots)

const runsAgain = (host: StructuredAgentSessionHost, sessionId: string): boolean =>
  host.hasSession(sessionId) ||
  host.reads.agentStarting(sessionId) ||
  host.reads.startWindingDown(sessionId)

/** The Home, read now, that can take over this side chat's Runs: its own person's, and taking mail. */
export function homeToTakeRuns(
  rt: OrcaRuntimeService,
  botId: string,
  chatId: string
): OrcaSessionId | null {
  const bot = rt.parts.bots.records.list().find((entry) => entry.id === botId)
  // A background run's chat hands nothing over.
  if (
    !bot ||
    suppressed.has(botId) ||
    botChatMailReachNow(rt, bot, chatId).kind === 'unavailable'
  ) {
    return null
  }
  const homeOf = botHomeOfChat(rt, bot, chatId)
  const home = toOrcaId(botHome(bot, homeOf))
  const theirs = chatPersonOf(rt, [bot], chatId).starter === botHomeKey(homeOf)
  return home &&
    home !== chatId &&
    theirs &&
    botChatMailReachNow(rt, bot, home).kind === 'reachable'
    ? home
    : null
}

export function prepareClosingBotSideChatHandover(
  host: StructuredAgentSessionHost,
  sessionId: string,
  rt?: ClosingBotSideChatRuntime,
  skip?: boolean
): (() => Promise<unknown>) | null {
  if (skip || !runsBots(rt)) {
    return null
  }
  const bot = botOfSession(rt.parts.bots.records, sessionId, host)
  const root = bot ? toOrcaId(sessionId) : null
  const isHome = Boolean(bot && root && botHomeOfSession(bot, root, rootOf) !== null)
  if (!bot || !root || isHome || suppressed.has(bot.id)) {
    return null
  }
  const rec = host.deps.store.getConversation(sessionId)
  if (isBotBackgroundRun(rt.parts.bots.lookAround, rec ?? { sessionId })) {
    return null
  }
  const opts = {
    sessionIds: [sessionId],
    chatId: root,
    chatTitle: rec?.conversationName ?? null,
    reason: 'closed' as const
  }
  return () =>
    runsAgain(host, sessionId) ? Promise.resolve(EMPTY) : handOverBotChatToHome(rt, bot, opts)
}

async function retargetAutos(
  rt: OrcaRuntimeService,
  autos: readonly Automation[],
  homeOf: BotHomeOf
) {
  const targets = autos.filter((a) => Boolean(a.bot?.chat))
  if (!targets.length) {
    return
  }
  const home = homeOf === 'owner' ? undefined : homeOf.accountId
  const clearBotChat = home ? ({ home } as const) : true
  const results = await rt.parts.commands.automations
    .updateMany(targets.map((a) => ({ id: a.id, updates: { clearBotChat } })))
    .catch((e: unknown) => {
      console.warn('[bots] retarget batch failed', e)
      return []
    })
  for (const r of results) {
    if ('error' in r) {
      console.warn('[bots] retarget failed', r.id, r.error)
    }
  }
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
    /** Open incoming requests a replaced Home Chat had read, already moved to its successor. */
    readRequests?: readonly ReadBotRequest[]
  }
) {
  try {
    const raw = input.chatId ? [...input.sessionIds, input.chatId] : input.sessionIds
    const fromIds = [
      ...new Set(raw.flatMap((id) => (isOrcaSessionId(id) ? [canonicalOrcaSessionId(id), id] : [])))
    ]
    const chatId = input.chatId ? rootOf(input.chatId) : (fromIds[0] ?? '')
    if (suppressed.has(bot.id) || !chatId) {
      return EMPTY
    }
    const { reason, chatTitle, targetSessionId: tgt, readRequests = [] } = input
    const isRep = reason === 'replaced'
    let db = rt.parts.orchestration.getExistingOrchestrationDb()
    const matchIds = new Set<string>([...fromIds, chatId])
    const move = (to: OrcaSessionId) => {
      if (!db) {
        return false
      }
      const activeDb = db
      const opts = isRep ? { reopenQuestionsOf: fromIds.map((id) => `session:${id}`) } : undefined
      return (
        fromIds.filter((f) => f !== to && handOverCoordinatorChatRuns(activeDb, f, to, opts))
          .length > 0
      )
    }
    const autosOf = () =>
      sideChatBoundAutomations(rt.parts.commands.automations.list(), bot.id, matchIds)
    const isHome = !isRep && reason !== 'deleted' && botHomeOfSession(bot, chatId, rootOf) !== null
    let resolvedHome: BotHomeOf | undefined = input.homeOf
    const resolveHomeOf = (): BotHomeOf => {
      if (resolvedHome !== undefined) {
        return resolvedHome
      }
      resolvedHome = bot.shares?.length ? botHomeOfChat(rt, bot, chatId) : 'owner'
      return resolvedHome
    }
    let target = toOrcaId(tgt)
    let runs: SideChatRuns
    let handedOver = false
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
      const store = !isRep
        ? await rt.parts.bots.botItems?.existingStore?.().catch(() => null)
        : null
      const chatIds = [...matchIds]
      const listed = await store?.openInChats(bot.id, chatIds, LIMIT).catch(() => null)
      if (suppressed.has(bot.id)) {
        return EMPTY
      }
      items = listed?.items ?? []
      totalItems = listed?.total ?? 0
      runs = readSideChatRuns(db, fromIds, tgt !== undefined)
      const autos = autosOf()
      questions = readSideChatOpenQuestions(db, fromIds)
      const owesNoneElse = !items.length && !questions.length && !autos.some((a) => a.enabled)
      const leftBehind =
        reason === 'closed' && owesNoneElse && runs.runIds.length > 0 && !runs.unfinished
      const host = leftBehind ? getStructuredAgentSessionHost() : null
      if (host && input.sessionIds.some((id) => runsAgain(host, id))) {
        return EMPTY
      }
      // Home can still follow up on what such a worker left; it needs no notice of it.
      const home = leftBehind ? homeToTakeRuns(rt, bot.id, chatId) : null
      if (home || (owesNoneElse && !runs.runIds.length)) {
        if (db && (isRep || !isHome)) {
          unbindFinishedRuns(db, runs.finished, fromIds)
        }
        const moved = home !== null && move(home)
        if (autos.length) {
          await retargetAutos(rt, autos, resolveHomeOf())
        }
        return moved ? { handedOver: true, targetSessionId: home, notified: false } : EMPTY
      }
      if (tgt === undefined) {
        const homeOf = resolveHomeOf()
        const mod = await import('../chats/bot-mail-chat')
        const ensured = await mod.botHomeTakingItems(rt, bot, homeOf, chatId, chatIds, totalItems)
        // Fall back to saved Home id so transient Home-open errors never strand SQLite custody.
        target = toOrcaId(ensured) ?? (isRep ? null : toOrcaId(botHome(bot, homeOf)))
        db ??= rt.parts.orchestration.getExistingOrchestrationDb() ?? null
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
        if (!target && (isRep || !isHome) && autos.length) {
          await retargetAutos(rt, autos, resolveHomeOf())
        }
        return { handedOver: false, targetSessionId: target, notified: false }
      }
      handedOver = runs.runIds.length > 0 && move(target)
    }
    const matched = autosOf()
    const activeAutos = matched.filter((a) => a.enabled)
    const to = formatOrcaSessionAddress(target)
    const dedupeThread = `side-chat-handover:${to}:${chatId}`
    const work: SideChatNoticeWork = {
      runIds: [...runs.runIds].sort(),
      dispatchIds: runs.workers.map((w) => w.id),
      itemNumbers: items.map((i) => i.number).sort((a, b) => a - b),
      automationIds: activeAutos.map((a) => a.id),
      questionMessageIds: questions.map((q) => q.id),
      incomingRequestIds: readRequests.map((request) => request.id)
    }
    let notified = false
    if (runs.runIds.length || items.length || activeAutos.length) {
      db ??= rt.parts.orchestration.getOrchestrationDb()
    }
    if (db && !unreadNoticesCover(db, { threadId: dedupeThread, to }, work)) {
      try {
        const title = clipTitle(chatTitle)
        const label = title ? `"${title}" (chat:${chatId})` : `chat:${chatId}`
        const extra = totalItems > items.length ? ` (+${totalItems - items.length} more)` : ''
        const fmtItem = (x: BotItemRecord) => {
          const itemTitle = clipTitle(x.title)
          return `#${x.number}${itemTitle ? ` "${itemTitle}"` : ''} (${x.status === 'working' ? 'in progress' : x.status.replace('_', ' ')})`
        }
        const lead = isRep
          ? `Your previous Home Chat (${label}) was replaced. Its active orchestration Runs, chat-bound waits and open incoming requests were handed over here.`
          : `Side chat ${label} was ${reason}. Orca handed its custody over to Home Chat, so worker reports, item mail, and linked waits now route here.`
        const aLine = activeAutos.length
          ? `Active waits/automations routed here: ${activeAutos.map((a) => `"${clipTitle(a.name) ?? a.id}"`).join(', ')}.`
          : ''
        const iLine = items.length ? `Open items: ${items.map(fmtItem).join(', ')}${extra}.` : ''
        const qLine = sideChatQuestionsLine(questions)
        const rLine = readRequestsLine(readRequests, to)
        const body = [lead, iLine, sideChatRunsLine(runs), aLine, rLine, qLine]
          .filter(Boolean)
          .join('\n')
        const subjectTitle = clipTitle(chatTitle, 50)
        const subject = isRep
          ? 'Inherited active work from replaced Home Chat'
          : `Side chat ${subjectTitle ? `"${subjectTitle}"` : chatId.slice(0, 8)} ${reason === 'deleted' ? 'was deleted' : 'closed'}`
        const payload = JSON.stringify({
          sideChatHandover: chatId,
          botId: bot.id,
          reason,
          ...work
        })
        db.messages.insertMessage({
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
        // Requests belong to the posted notice even if waking the new Home fails.
        notified = true
        rt.parts.mail.notifyMessageArrived(to, 'status')
      } catch (e) {
        const action = notified ? 'deliver' : 'post'
        console.warn(`[bots] could not ${action} side-chat handover notice`, e)
      }
    }
    if (matched.length) {
      await retargetAutos(rt, matched, resolveHomeOf())
    }
    return { handedOver, targetSessionId: target, notified }
  } catch (e) {
    console.warn('[bots] could not hand over closed bot chat work to Home Chat', e)
    return EMPTY
  }
}
