// Drains a Telegram bot's owed replies: every page, one post per answer, resumable after a failure.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '../../shared/bot-types'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  enqueueLocalTurnReply,
  localFailureText,
  LOCAL_REPORT_DELIVERY_PREFIX,
  localOwnedTurnReplyProse
} from '../external-conversations/local-connector-replies'
import {
  parseTelegramConversationExternalId,
  type TelegramConversationTarget
} from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { deliverTelegramAnswer, telegramReplyAccount } from './telegram-bridge-delivery'
import type { TelegramAckTarget, TurnSlot } from './telegram-bridge-slots'
import type { TelegramStateStore } from './telegram-state-store'

const PAGE_ROWS = 50
const REMEMBERED_ANSWERS = 500
// Deliberate silence, an answer posted with another message's, or a Stop that already said so: Slack
// posts none of them either.
const SILENT_OUTCOMES = new Set(['quiet', 'unattributed', 'stop_covered'])

/** One answer's progress, kept across drains so a retry neither resends what Telegram took nor
 *  closes another message's status. */
type AnswerProgress = {
  rows: Set<string>
  slot?: TurnSlot
  retiredSlots: TurnSlot[]
  chunksSent: number
  posted: boolean
  acksCleared: boolean
}

/** Progress per answer; oldest forgotten first. */
export class TelegramAnswerProgress {
  private readonly answers = new Map<string, AnswerProgress>()

  get(key: string): AnswerProgress {
    let entry = this.answers.get(key)
    if (!entry) {
      entry = {
        rows: new Set(),
        retiredSlots: [],
        chunksSent: 0,
        posted: false,
        acksCleared: false
      }
      this.answers.set(key, entry)
      if (this.answers.size > REMEMBERED_ANSWERS) {
        this.answers.delete(this.answers.keys().next().value!)
      }
    }
    return entry
  }

  clearBot(telegramBotId?: string): void {
    const prefix = telegramBotId ? `telegram:${telegramBotId}:` : ''
    for (const key of this.answers.keys()) {
      if (key.startsWith(prefix)) {
        this.answers.delete(key)
      }
    }
  }
}

function isPermanentSendFailure(err: unknown): boolean {
  return (
    err instanceof TelegramApiError &&
    err.kind !== 'entity_parse' &&
    err.kind !== 'rate_limit' &&
    err.kind !== 'network' &&
    err.migrateToChatId === undefined &&
    (err.httpStatus === 400 || err.httpStatus === 403 || err.httpStatus === 404)
  )
}

export type DrainTelegramOutboxParams = {
  journal: ConnectorReplyJournal
  telegramBotId: string
  client: TelegramBotApiClient
  stateStore: TelegramStateStore
  getBot: () => Bot | null
  finishSlot: (id: string, count: number) => Promise<TurnSlot | TurnSlot[] | undefined>
  clearAckReactions?: (targets: readonly TelegramAckTarget[]) => Promise<void>
  progress: TelegramAnswerProgress
  onRetryAfter?: (delayMs: number) => void
  now: () => number
}

/** Persists or delivers a non-outbox Telegram turn-end reply (e.g. a worker report). */
export async function handleTelegramTurnEndReply(input: {
  client: TelegramBotApiClient | null
  stateStore: TelegramStateStore
  replyJournal: ConnectorReplyJournal | null | undefined
  target: TelegramConversationTarget
  bot: Bot | null
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
}): Promise<void> {
  const { client, stateStore, replyJournal, target, bot, event } = input
  const { externalId } = event.conversation
  const ownedReply = localOwnedTurnReplyProse(event)
  if (ownedReply) {
    const queued = await enqueueLocalTurnReply(
      replyJournal,
      telegramReplyAccount(target.telegramBotId),
      event
    ).catch(() => false)
    if (!queued && client) {
      await deliverTelegramAnswer({
        client,
        stateStore,
        externalId,
        target,
        markdown: ownedReply,
        botName: bot?.name ?? 'Orca'
      }).catch(() => undefined)
    }
    return
  }
  if (
    client &&
    event.origin === 'local' &&
    bot?.telegramMirror &&
    event.lastAssistantMessage?.trim()
  ) {
    await deliverTelegramAnswer({
      client,
      stateStore,
      externalId,
      target,
      markdown: event.lastAssistantMessage,
      botName: bot.name
    }).catch(() => undefined)
  }
}

/** Reads every page; false when a failure stopped it (a retry is then scheduled). */
export async function drainTelegramOutboxForBot(p: DrainTelegramOutboxParams): Promise<boolean> {
  let after: string | null = null
  for (;;) {
    let page: JournalConnectorReplyRow[]
    try {
      page = await p.journal.readOwed(telegramReplyAccount(p.telegramBotId), after, PAGE_ROWS)
    } catch {
      p.onRetryAfter?.(15_000)
      return false
    }
    after = page.at(-1)?.deliveryId ?? after
    const groups = new Map<string, JournalConnectorReplyRow[]>()
    for (const row of page) {
      if (row.fill && parseTelegramConversationExternalId(row.conversation.externalId)) {
        const key = `${row.conversation.externalId}\0${row.fill.answerDeliveryId}`
        groups.set(key, [...(groups.get(key) ?? []), row])
      }
    }
    for (const [key, group] of groups) {
      const outcome = await drainAnswer(p, p.progress.get(key), group)
      if (outcome === 'stop') {
        return false
      }
    }
    if (page.length < PAGE_ROWS) {
      return true
    }
  }
}

async function drainAnswer(
  p: DrainTelegramOutboxParams,
  progress: AnswerProgress,
  group: JournalConnectorReplyRow[]
): Promise<'done' | 'next' | 'stop'> {
  const first = group[0]!
  const externalId = first.conversation.externalId
  const target = parseTelegramConversationExternalId(externalId)!
  const fill = first.fill!
  // A slot per inbound message the answer covers; report rows have no slot of their own.
  const fresh = group.filter(
    (r) =>
      !progress.rows.has(r.deliveryId) && !r.deliveryId.startsWith(LOCAL_REPORT_DELIVERY_PREFIX)
  )
  if (fresh.length > 0) {
    const finished = await p.finishSlot(externalId, fresh.length)
    const retired = Array.isArray(finished) ? finished : finished ? [finished] : []
    progress.slot ??= retired[0]
    progress.retiredSlots.push(...retired)
    fresh.forEach((r) => progress.rows.add(r.deliveryId))
  }
  const clearAcks = async () => {
    if (!p.clearAckReactions || progress.acksCleared || progress.retiredSlots.length === 0) {
      return
    }
    progress.acksCleared = true
    await p.clearAckReactions(
      progress.retiredSlots.map((s) => ({ chatId: s.target.chatId, messageId: s.replyToMessageId }))
    )
  }
  const ack = () =>
    p.journal.sent(group.map((r) => ({ account: r.account, deliveryId: r.deliveryId })))
  try {
    if (!progress.posted && !SILENT_OUTCOMES.has(fill.outcome)) {
      const botName = p.getBot()?.name ?? 'Orca'
      const durationSec =
        fill.tookMs !== undefined
          ? Math.max(1, Math.round(fill.tookMs / 1000))
          : progress.slot
            ? Math.max(1, Math.round((p.now() - progress.slot.startedAt) / 1000))
            : undefined
      const prose = fill.prose?.trim()
      const sentence =
        prose ||
        localFailureText(fill, botName) ||
        outcomeSentence(fill.outcome, botName, fill.toolsRan)
      await deliverTelegramAnswer({
        client: p.client,
        stateStore: p.stateStore,
        externalId,
        target,
        markdown: !prose && fill.outcome === 'no_answer' ? `_${sentence}_` : sentence,
        botName,
        replyToMessageId: progress.slot?.replyToMessageId,
        durationSec,
        fromChunk: progress.chunksSent,
        onChunkSent: () => {
          progress.chunksSent += 1
        }
      })
    }
    progress.posted = true
    await clearAcks()
    await ack()
    return 'done'
  } catch (error) {
    console.warn('[telegram-bridge] reply delivery failed', error)
    if (progress.posted) {
      // Telegram has the answer; only the journal write is owed again.
      p.onRetryAfter?.(15_000)
      return 'next'
    }
    if (isPermanentSendFailure(error)) {
      await clearAcks()
      await ack().catch(() => p.onRetryAfter?.(15_000))
      return 'next'
    }
    if (error instanceof TelegramApiError && error.kind === 'rate_limit') {
      p.onRetryAfter?.(Math.max(1000, (error.retryAfterSec ?? 1) * 1000))
      return 'stop'
    }
    p.onRetryAfter?.(15_000)
    return 'next'
  }
}
