// Drains a Telegram bot's owed replies: every page, one post per answer, resumable after a failure.
import {
  isSystemNote,
  type JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import { localItemCards } from '../bots/items/bot-item-local-cards'
import type { Bot } from '../../shared/bot-types'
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
  type TelegramConversationTarget
} from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import { telegramChoicesKeyboard } from './telegram-reply-choices'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { deliverTelegramAnswer, telegramReplyAccount } from './telegram-bridge-delivery'
import type { AnswerProgress, TelegramFinishedSlot } from './telegram-answer-progress'
import { TelegramAnswerProgress } from './telegram-answer-progress'

export { TelegramAnswerProgress, type TelegramFinishedSlot }
import type { TelegramStateStore } from './telegram-state-store'

const PAGE_ROWS = 50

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
  /** Skips what a file is to carry, and what has to wait for that file. */
  isHeld?: (externalId: string, saidAt: number) => boolean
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
      const isHeld = row.fill && p.isHeld?.(row.conversation.externalId, row.fill.filledAt)
      if (row.fill && !isHeld && parseTelegramConversationExternalId(row.conversation.externalId)) {
        const key = `${row.conversation.externalId}\0${row.fill.answerDeliveryId}`
        groups.set(key, [...(groups.get(key) ?? []), row])
      }
    }
    // Within a turn, delivery ids are in no order.
    const saidAt = ([, [first]]: [string, JournalConnectorReplyRow[]]) => first?.fill?.filledAt ?? 0
    for (const [key, group] of [...groups].sort((a, b) => saidAt(a) - saidAt(b))) {
      const outcome = await drainAnswer(p, key, p.progress.get(key), group, botId)
      if (outcome === 'stop') {
        return false
      }
    }
    if (pageLength < PAGE_ROWS) {
      return true
    }
  }
}

function mergeSavedProgress(
  progress: AnswerProgress,
  saved: ReturnType<TelegramStateStore['getAnswerProgress']>
): void {
  if (!saved) {
    return
  }
  progress.chunksSent = Math.max(progress.chunksSent, saved.chunksSent)
  progress.posted = progress.posted || saved.posted
  progress.acceptedMessageId ??= saved.acceptedMessageId
  if (saved.pendingThreadMessageIds?.length) {
    progress.pendingThreadMessageIds = [
      ...new Set([...progress.pendingThreadMessageIds, ...saved.pendingThreadMessageIds])
    ]
  }
}

async function restorePendingThreadMessages(
  p: DrainTelegramOutboxParams,
  externalId: string,
  progress: AnswerProgress
): Promise<void> {
  for (const messageId of progress.pendingThreadMessageIds) {
    await p.stateStore.addMessageToThread(p.telegramBotId, externalId, messageId)
  }
}

function createProgressCallbacks(
  p: DrainTelegramOutboxParams,
  answerKey: string,
  progress: AnswerProgress
) {
  const saveProgress = (update: {
    chunksSent: number
    posted: boolean
    acceptedMessageId?: number | null
    pendingThreadMessageIds?: readonly number[]
  }) =>
    p.stateStore
      .saveAnswerProgress(p.telegramBotId, answerKey, update, p.now())
      .catch(() => undefined)
  return {
    onChunkSent: async () => {
      progress.chunksSent += 1
      await saveProgress({
        chunksSent: progress.chunksSent,
        posted: false,
        acceptedMessageId: progress.acceptedMessageId,
        pendingThreadMessageIds: [...progress.pendingThreadMessageIds]
      })
    },
    onMessageAccepted: async (messageId: number, wholeReply: boolean, trackThread = true) => {
      if (trackThread && !progress.pendingThreadMessageIds.includes(messageId)) {
        progress.pendingThreadMessageIds.push(messageId)
      }
      if (wholeReply) {
        progress.acceptedMessageId = messageId
      }
      await saveProgress({
        chunksSent: progress.chunksSent,
        posted: false,
        acceptedMessageId: progress.acceptedMessageId,
        pendingThreadMessageIds: [...progress.pendingThreadMessageIds]
      })
      await p.stateStore.flush().catch(() => undefined)
    }
  }
}

async function drainAnswer(
  p: DrainTelegramOutboxParams,
  answerKey: string,
  progress: AnswerProgress,
  group: JournalConnectorReplyRow[],
  botId: string | undefined
): Promise<'done' | 'next' | 'stop'> {
  mergeSavedProgress(progress, p.stateStore.getAnswerProgress(p.telegramBotId, answerKey))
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
    await restorePendingThreadMessages(p, externalId, progress)
    const { onChunkSent, onMessageAccepted } = createProgressCallbacks(p, answerKey, progress)
    const botName = p.getBot()?.name ?? 'Orca'
    const sentence =
      progress.posted ||
      progress.acceptedMessageId !== undefined ||
      leaveLineOutdated({ source: 'telegram', externalId }, first)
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
      const sent = await deliverTelegramAnswer({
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
        replyMarkup: telegramChoicesKeyboard(p.stateStore, p.telegramBotId, first.deliveryId),
        onChunkSent,
        onMessageAccepted
      })
      const post = botId && p.getBot()?.id === botId && sentOutboxPost(first, botId, sentence)
      if (post) {
        await noteTelegramPost(p.stateStore, externalId, sent.at(-1)?.message_id, post)
      }
    }
    const shouldPersistCompletion =
      sentence !== null ||
      progress.acceptedMessageId !== undefined ||
      progress.pendingThreadMessageIds.length > 0
    progress.posted = true
    if (shouldPersistCompletion) {
      await p.stateStore
        .saveAnswerProgress(
          p.telegramBotId,
          answerKey,
          {
            chunksSent: progress.chunksSent,
            posted: true,
            acceptedMessageId: null,
            pendingThreadMessageIds: []
          },
          p.now()
        )
        .then(() => p.stateStore.flush())
        .catch(() => undefined)
      progress.acceptedMessageId = undefined
      progress.pendingThreadMessageIds = []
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
