// Drains a Telegram bot's owed replies: every page, one post per answer, resumable after a failure.
import { randomUUID } from 'node:crypto'
import {
  isSystemNote,
  type JournalConnectorReplyRow
} from '#shared/agent-session/journal/journal-connector-reply'
import { showReplyChoices } from './telegram-reply-choices'
import { localItemCards } from '../bots/items/bot-item-local-cards'
import type { Bot } from '#shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { dropStaleBindingReplies } from '../local-connectors/disconnect-replies'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  leaveLineOutdated,
  notifyLocalLeaveLineTaken
} from '../external-conversations/external-conversation-leave-lines'
import {
  isLocalDirectDeliveryId,
  localOwnedTurnReplyProse,
  localPostsSettled,
  localReplyText,
  sentOutboxPost
} from '../external-conversations/local-connector-replies'
import { mapTelegramActionError } from './telegram-action-refs'
import { noteTelegramPost } from './telegram-own-posts'
import {
  parseTelegramConversationExternalId,
  telegramConversationExternalId,
  type TelegramConversationTarget
} from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { deliverTelegramAnswer, telegramReplyAccount } from './telegram-bridge-delivery'
export type TelegramFinishedSlot = { startedAt: number; meta: { replyToMessageId: number } }
import type { TelegramStateStore } from './telegram-state-store'

const PAGE_ROWS = 50
const REMEMBERED_ANSWERS = 500

/** One answer's progress, kept across drains so a retry neither resends what Telegram took nor
 *  closes another message's status. */
type AnswerProgress = {
  rows: Set<string>
  slot?: TelegramFinishedSlot
  chunksSent: number
  posted: boolean
}

/** Progress per answer; oldest forgotten first. */
export class TelegramAnswerProgress {
  private readonly answers = new Map<string, AnswerProgress>()

  get(key: string): AnswerProgress {
    let entry = this.answers.get(key)
    if (!entry) {
      entry = { rows: new Set(), chunksSent: 0, posted: false }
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

function parseTelegramDeliveryMessageId(
  deliveryId: string,
  target: TelegramConversationTarget
): number | undefined {
  const parts = deliveryId.split(':')
  if (
    parts.length !== 4 ||
    parts[0] !== 'tg' ||
    parts[1] !== target.telegramBotId ||
    Number(parts[2]) !== target.chatId
  ) {
    return undefined
  }
  const msgId = Number(parts[3])
  return Number.isSafeInteger(msgId) && msgId > 0 ? msgId : undefined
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
  installationId?: string
  getInstallationId?: (id: string) => string | undefined
  getClient?: (id: string) => TelegramBotApiClient | null
  isCurrent?: () => boolean
  client: TelegramBotApiClient
  stateStore: TelegramStateStore
  getBot: () => Bot | null
  finishSlot: (
    id: string,
    deliveryIds: readonly string[]
  ) => Promise<TelegramFinishedSlot | undefined>
  clearAckReactions?: (deliveryIds: readonly string[]) => Promise<void>
  progress: TelegramAnswerProgress
  onRetryAfter?: (delayMs: number) => void
  now: () => number
}

/** Delivers read-only fallback Telegram turn-end replies; durable reports use the outbox. */
export async function handleTelegramTurnEndReply(input: {
  client: TelegramBotApiClient | null
  stateStore: TelegramStateStore
  target: TelegramConversationTarget
  bot: Bot | null
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
  clearAckForTurnEnd?: (botId: string, externalId: string, deliveryId?: string) => Promise<void>
}): Promise<boolean> {
  const { client, stateStore, target, bot, event, clearAckForTurnEnd } = input
  if (!client) {
    return false
  }
  const { externalId } = event.conversation
  const ownedReply = localOwnedTurnReplyProse(event)
  if (ownedReply) {
    const delivered = await deliverTelegramAnswer({
      client,
      stateStore,
      externalId,
      target,
      markdown: ownedReply,
      botName: bot?.name ?? 'Orca'
    }).then(
      () => true,
      () => false
    )
    if (delivered) {
      void clearAckForTurnEnd?.(target.telegramBotId, externalId, event.answerDeliveryId)?.catch(
        () => undefined
      )
    }
    return delivered
  }
  return false
}

/** Reads every page; false when a failure stopped it (a retry is then scheduled). */
export async function drainTelegramOutboxForBot(p: DrainTelegramOutboxParams): Promise<boolean> {
  // The account can move to another bot while a post is on its way.
  const botId = p.getBot()?.id
  await p.stateStore.load().catch(() => undefined)
  const installationId = p.installationId ?? p.getInstallationId?.(p.telegramBotId)
  const isCurrent =
    p.isCurrent ??
    (p.getClient || p.getInstallationId
      ? () =>
          (!p.getClient || p.getClient(p.telegramBotId) === p.client) &&
          (!p.getInstallationId || p.getInstallationId(p.telegramBotId) === installationId)
      : undefined)
  let after: string | null = null
  for (;;) {
    let page: JournalConnectorReplyRow[]
    let pageLength: number
    try {
      page = await p.journal.readOwed(telegramReplyAccount(p.telegramBotId), after, PAGE_ROWS)
      pageLength = page.length
      after = page.at(-1)?.deliveryId ?? after
      const filtered = await dropStaleBindingReplies(p.journal, page, installationId, isCurrent)
      if (!filtered) {
        return false
      }
      page = filtered
    } catch {
      p.onRetryAfter?.(15_000)
      return false
    }
    const groups = new Map<string, JournalConnectorReplyRow[]>()
    for (const row of page) {
      if (row.fill && parseTelegramConversationExternalId(row.conversation.externalId)) {
        const key = `${row.conversation.externalId}\0${row.fill.answerDeliveryId}`
        groups.set(key, [...(groups.get(key) ?? []), row])
      }
    }
    for (const [key, group] of groups) {
      const outcome = await drainAnswer(p, key, p.progress.get(key), group, botId, installationId)
      if (outcome === 'stop') {
        return false
      }
    }
    if (pageLength < PAGE_ROWS) {
      return true
    }
  }
}

async function drainAnswer(
  p: DrainTelegramOutboxParams,
  answerKey: string,
  progress: AnswerProgress,
  group: JournalConnectorReplyRow[],
  botId: string | undefined,
  installationId: string | undefined
): Promise<'done' | 'next' | 'stop'> {
  const saved = p.stateStore.getAnswerProgress(p.telegramBotId, answerKey)
  if (saved) {
    progress.chunksSent = Math.max(progress.chunksSent, saved.chunksSent)
    progress.posted = progress.posted || saved.posted
  }
  const first = group[0]!
  const externalId = first.conversation.externalId
  const target = parseTelegramConversationExternalId(externalId)!
  const fill = first.fill!
  // A slot per inbound message the answer covers; report and post-first rows have no slot of their own.
  const fresh = group.filter(
    (r) => !progress.rows.has(r.deliveryId) && !isLocalDirectDeliveryId(r.deliveryId)
  )
  if (fresh.length > 0) {
    const slot = await p.finishSlot(
      externalId,
      fresh.map((r) => r.deliveryId)
    )
    progress.slot ??= slot
    fresh.forEach((r) => progress.rows.add(r.deliveryId))
  }
  const clearAcks = () => {
    void p.clearAckReactions?.(group.map((r) => r.deliveryId))?.catch(() => undefined)
  }
  const settled = (refusal: string | null) =>
    localPostsSettled(
      group.map((r) => r.deliveryId),
      refusal
    )
  const ack = async () => {
    await p.journal.sent(group.map((r) => ({ account: r.account, deliveryId: r.deliveryId })))
    localItemCards()?.replySent(first.account, externalId)
  }
  try {
    const botName = p.getBot()?.name ?? 'Orca'
    const sentence =
      progress.posted || leaveLineOutdated({ source: 'telegram', externalId }, first)
        ? null
        : localReplyText(fill, botName, botName)
    if (sentence) {
      const durationSec =
        fill.tookMs !== undefined
          ? Math.max(1, Math.round(fill.tookMs / 1000))
          : progress.slot
            ? Math.max(1, Math.round((p.now() - progress.slot.startedAt) / 1000))
            : undefined
      const replyToMessageId =
        parseTelegramDeliveryMessageId(fill.answerDeliveryId, target) ??
        parseTelegramDeliveryMessageId(first.deliveryId, target) ??
        progress.slot?.meta.replyToMessageId
      const labels = fill.choices
      const delivery: Parameters<typeof deliverTelegramAnswer>[0] = {
        withChoices: Boolean(labels),
        client: p.client,
        stateStore: p.stateStore,
        externalId,
        target,
        markdown:
          isSystemNote(fill) || (!fill.prose?.trim() && fill.outcome === 'no_answer')
            ? `_${sentence}_`
            : sentence,
        botName,
        replyToMessageId,
        durationSec,
        fromChunk: progress.chunksSent,
        onChunkSent: async (message, last) => {
          progress.chunksSent += 1
          const choice =
            last && labels
              ? {
                  token: `c~${randomUUID()}`,
                  externalId,
                  sessionId: first.sessionId,
                  botId: p.getBot()?.id ?? '',
                  bindingId: installationId,
                  chatId: message.chat.id,
                  messageId: message.message_id,
                  labels
                }
              : undefined
          await p.stateStore.saveAnswerProgress(
            p.telegramBotId,
            answerKey,
            {
              chunksSent: progress.chunksSent,
              posted: false,
              ...(choice ? { choice } : {})
            },
            p.now()
          )
        }
      }
      const sent = await deliverTelegramAnswer(delivery)
      const post = botId && p.getBot()?.id === botId && sentOutboxPost(first, botId, sentence)
      if (post) {
        await noteTelegramPost(p.stateStore, externalId, sent.at(-1)?.message_id, post)
      }
      const choice = p.stateStore.getAnswerProgress(p.telegramBotId, answerKey)?.choice
      if (labels && choice && choice.selected === undefined) {
        await p.stateStore.flush()
        try {
          await showReplyChoices(p.client, choice)
        } catch (error) {
          const chatId = error instanceof TelegramApiError ? error.migrateToChatId : undefined
          if (chatId === undefined || chatId === choice.chatId) {
            throw error
          }
          // A moved group numbers its messages anew. Only the last chunk needs a new post.
          const destination = { ...target, chatId, rootMessageId: undefined, threadId: undefined }
          progress.chunksSent -= 1
          await deliverTelegramAnswer({
            ...delivery,
            externalId: telegramConversationExternalId(destination),
            target: destination,
            replyToMessageId: undefined,
            fromChunk: progress.chunksSent
          })
          const moved = p.stateStore.getAnswerProgress(p.telegramBotId, answerKey)?.choice
          if (!moved || moved === choice) {
            throw error
          }
          await p.stateStore.flush()
          await showReplyChoices(p.client, moved)
        }
      }
    }
    progress.posted = true
    if (sentence) {
      await p.stateStore
        .saveAnswerProgress(
          p.telegramBotId,
          answerKey,
          { chunksSent: progress.chunksSent, posted: true },
          p.now()
        )
        .then(() => p.stateStore.flush())
        .catch(() => undefined)
    }
    await ack()
    settled(null)
    clearAcks()
    notifyLocalLeaveLineTaken('telegram', externalId, fill.turnStartedAt)
    return 'done'
  } catch (error) {
    console.warn('[telegram-bridge] reply delivery failed', error)
    if (progress.posted) {
      // Telegram has the answer; only the journal write is owed again.
      p.onRetryAfter?.(15_000)
      return 'next'
    }
    if (isPermanentSendFailure(error)) {
      const { message } = mapTelegramActionError(error, 'that group')
      const partly = message.replace('Nothing sent.', 'Only its first part was posted.')
      settled(progress.chunksSent > 0 ? partly : message)
      await ack().catch(() => p.onRetryAfter?.(15_000))
      clearAcks()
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
