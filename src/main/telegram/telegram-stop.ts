// Turn-scoped and queued-message Stop handling for Telegram status cards.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import type { TelegramRoutedCallback } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import {
  resolveTelegramCallback,
  telegramReplyAccount,
  type PendingTelegramPrompt
} from './telegram-bridge-delivery'
import type { TelegramTurnSlot, TelegramTurnUi } from './telegram-bridge-slots'
import type { TelegramAnswerProgress } from './telegram-reply-drain'
import type { TelegramStateStore } from './telegram-state-store'

const isPermanentDeleteError = (err: unknown): boolean =>
  err instanceof TelegramApiError &&
  (err.httpStatus === 400 || err.httpStatus === 403 || err.httpStatus === 404)

export type TelegramStopContext = {
  ui: TelegramTurnUi
  stateStore: TelegramStateStore
  ackReactions: ConnectorAckReactions<{ chatId: number; messageId: number }>
  progress: TelegramAnswerProgress
  replyJournal?: () => ConnectorReplyJournal | null
  seam: ExternalConversationSeam | null
  host: () => ExternalConversationHost
  client: TelegramBotApiClient
  botId: string
  now: () => number
}

async function settleCancelledTelegramSlot(
  ctx: TelegramStopContext,
  slot: TelegramTurnSlot,
  text: string,
  ackWithdrawn: boolean
): Promise<void> {
  const { ui, stateStore, ackReactions, progress, replyJournal, client, botId, now } = ctx
  const deliveryId = slot.deliveryIds[0]
  if (ackWithdrawn && deliveryId) {
    const answerKey = `${slot.externalId}\0${deliveryId}`
    const entry = progress.get(answerKey)
    entry.rows.add(deliveryId)
    entry.posted = true
    await stateStore
      .saveAnswerProgress(botId, answerKey, { chunksSent: 1, posted: true }, now())
      .then(() => stateStore.flush())
      .catch(() => undefined)
    await replyJournal?.()
      ?.sent([{ account: telegramReplyAccount(botId), deliveryId }])
      .catch(() => undefined)
  }
  if (!slot.active) {
    return
  }
  const ref = slot.statusRef
  ui.removeSlot(slot.externalId, slot)
  slot.statusRef = undefined
  if (ref) {
    const edited = await client.editMessageText({ ...ref, text }).then(
      () => true,
      () => false
    )
    if (edited) {
      await stateStore
        .removePendingStatusMessage(botId, ref.chatId, ref.messageId)
        .catch(() => undefined)
    } else if (await client.deleteMessage(ref).then(() => true, isPermanentDeleteError)) {
      await stateStore
        .removePendingStatusMessage(botId, ref.chatId, ref.messageId)
        .catch(() => undefined)
    }
  }
  if (ackWithdrawn) {
    await ackReactions.clear(botId, slot.deliveryIds)
  }
}

/** Handles a Telegram Stop button tap: cancels only a queued message without stopping the running turn. */
export async function stopTelegramSlot(
  ctx: TelegramStopContext,
  token: string,
  queryId: string
): Promise<string> {
  const slot = ctx.ui.findStopByToken(token)
  if (!slot) {
    return 'Stopping…'
  }
  const key = { source: 'telegram' as const, externalId: slot.externalId }
  if (slot.turnId !== undefined) {
    await ctx.seam?.cancel(ctx.host(), key, `tg-stop:${queryId}`, slot.turnId)
    return 'Stopping…'
  }
  const deliveryId = slot.deliveryIds[0]
  const isHead = ctx.ui.turns.get(slot.externalId)?.[0] === slot
  const dropped = Boolean(
    deliveryId &&
    ctx.seam?.cancelQueued &&
    (await ctx.seam.cancelQueued(ctx.host(), key, deliveryId)) === 'dropped'
  )
  if (dropped) {
    await settleCancelledTelegramSlot(ctx, slot, 'Cancelled.', true)
    return 'Cancelled.'
  }
  if (!isHead) {
    if (!slot.meta.admitted) {
      slot.meta.cancelRequested = true
      return 'Cancelling…'
    }
    await settleCancelledTelegramSlot(ctx, slot, 'Already sent.', false)
    return 'Already sent.'
  }
  await ctx.seam?.cancel(ctx.host(), key, `tg-stop:${queryId}`)
  return 'Stopping…'
}

/** Applies a Stop pressed on a queued Telegram slot before admission returned. */
export async function settleDeferredTelegramCancel(
  ctx: TelegramStopContext,
  slot: TelegramTurnSlot
): Promise<void> {
  const deliveryId = slot.deliveryIds[0]
  if (!deliveryId || !slot.active) {
    return
  }
  const key = { source: 'telegram' as const, externalId: slot.externalId }
  const dropped = Boolean(
    ctx.seam?.cancelQueued &&
    (await ctx.seam.cancelQueued(ctx.host(), key, deliveryId)) === 'dropped'
  )
  if (dropped) {
    await settleCancelledTelegramSlot(ctx, slot, 'Cancelled.', true)
    return
  }
  if (ctx.ui.turns.get(slot.externalId)?.[0] !== slot) {
    await settleCancelledTelegramSlot(ctx, slot, 'Already sent.', false)
  }
}

export function scheduleTelegramDrainRetry(
  retryTimers: Map<string, ReturnType<typeof setTimeout>>,
  id: string,
  delayMs: number,
  onRetry: () => void
): void {
  clearTimeout(retryTimers.get(id))
  const timer = setTimeout(
    () => {
      retryTimers.delete(id)
      onRetry()
    },
    Math.max(100, delayMs)
  )
  timer.unref?.()
  retryTimers.set(id, timer)
}

export function clearTelegramBotState(
  turnUi: TelegramTurnUi,
  ackReactions: ConnectorAckReactions<{ chatId: number; messageId: number }>,
  sweeping: Map<string, object>,
  progress: TelegramAnswerProgress,
  prompts: ConnectorPromptCards<PendingTelegramPrompt>,
  retryTimers: Map<string, ReturnType<typeof setTimeout>>,
  id?: string
): void {
  turnUi.clearAccount(id)
  ackReactions.forget(id)
  if (id) {
    sweeping.delete(id)
  } else {
    sweeping.clear()
  }
  progress.clearBot(id)
  prompts.clear(id ? `telegram:${id}:` : '')
  for (const [botId, timer] of retryTimers) {
    if (!id || botId === id) {
      clearTimeout(timer)
      retryTimers.delete(botId)
    }
  }
}

export function handleTelegramBridgeCallback(
  ctx: TelegramStopContext,
  cb: TelegramRoutedCallback,
  prompts: ConnectorPromptCards<PendingTelegramPrompt>,
  answering: Set<string>
): Promise<void> {
  return resolveTelegramCallback({
    cb,
    client: ctx.client,
    seam: ctx.seam,
    host: ctx.host,
    onStop: (token, queryId) => stopTelegramSlot(ctx, token, queryId),
    prompts,
    answering
  })
}
