// Telegram adapter over shared LocalTurnUi: typing refresh, liveness check, status message, Stop, and orphan sweep.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { LocalTurnUi, type ActiveTurnSlot } from '../local-connectors/turn-ui'
import type { TelegramConversationTarget } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildStopKeyboard, telegramReplyAccount } from './telegram-bridge-delivery'
import type { TelegramSlotHooks } from './telegram-draft-stop'
import { handleTelegramTurnEndReply } from './telegram-reply-drain'
import type { TelegramStateStore } from './telegram-state-store'

const TYPING_REFRESH_MS = 4_500
const MAX_UNBOUND_SLOT_TTL_MS = 10 * 60_000

export const telegramDeliveryId = (botId: string, chatId: number, msgId: number): string =>
  `tg:${botId}:${chatId}:${msgId}`

export type TelegramStatusRef = { chatId: number; messageId: number }
export type TelegramSlotMeta = {
  client: TelegramBotApiClient
  target: TelegramConversationTarget
  replyToMessageId: number
  typingTimer?: ReturnType<typeof setTimeout>
  admitted?: boolean
}
export type TelegramTurnSlot = ActiveTurnSlot<TelegramSlotMeta, TelegramStatusRef>
export type TelegramTurnUi = LocalTurnUi<TelegramSlotMeta, TelegramStatusRef>

const isPermanentDeleteError = (err: unknown): boolean =>
  err instanceof TelegramApiError &&
  (err.httpStatus === 400 || err.httpStatus === 403 || err.httpStatus === 404)

export function createTelegramTurnUi(p: {
  stateStore: TelegramStateStore
  now: () => number
  getClient?: (id: string) => TelegramBotApiClient | null
  statusThrottleMs?: number
  liveness?: {
    seam: () => ExternalConversationSeam | null
    host: () => ExternalConversationHost
  }
  slotHooks?: () => TelegramSlotHooks | null
  onGone?: (slot: TelegramTurnSlot) => void | Promise<void>
}): TelegramTurnUi {
  const { stateStore, now, getClient, statusThrottleMs, liveness, onGone } = p
  const topicOf = (t: TelegramConversationTarget) => (t.kind === 'topic' ? t.threadId : undefined)
  const isTurnGone = (externalId: string, slot: TelegramTurnSlot): boolean => {
    const seam = slot.meta.admitted ? liveness?.seam() : null
    const chatHost = liveness?.host().chat
    const linked =
      seam?.linkedChat && chatHost ? seam.linkedChat({ source: 'telegram', externalId }) : undefined
    if (linked === undefined) {
      return false
    }
    const chat = linked ? chatHost!.current() : null
    return !linked || !chat || !chat.deps.store.getConversation(linked.sessionId)
  }
  const ui: TelegramTurnUi = new LocalTurnUi<TelegramSlotMeta, TelegramStatusRef>({
    now,
    activityThrottleMs: statusThrottleMs ?? 3_000,
    statusKey: (botId, ref) => `${botId}:${ref.chatId}:${ref.messageId}`,
    onSlotStart: (slot) => {
      p.slotHooks?.()?.onSlotStart(slot)
      const { client, target } = slot.meta
      const sendTyping = () =>
        void client
          .sendChatAction({
            chatId: target.chatId,
            action: 'typing',
            messageThreadId: topicOf(target)
          })
          .catch(() => undefined)
      sendTyping()
      const tick = (): void => {
        if (!slot.active) {
          return
        }
        slot.meta.typingTimer = setTimeout(() => {
          if (!slot.active) {
            return
          }
          if (
            isTurnGone(slot.externalId, slot) ||
            (slot.turnId === undefined && now() - slot.startedAt >= MAX_UNBOUND_SLOT_TTL_MS)
          ) {
            void ui.finishSlot(slot.externalId, slot).then(() => onGone?.(slot))
            return
          }
          sendTyping()
          tick()
        }, TYPING_REFRESH_MS)
        slot.meta.typingTimer.unref?.()
      }
      tick()
    },
    onSlotStop: (s) => {
      clearTimeout(s.meta.typingTimer)
      s.meta.typingTimer = undefined
      p.slotHooks?.()?.onSlotStop(s)
    },
    postStatus: async (s) => {
      const { client, target, replyToMessageId } = s.meta
      const msg = await client
        .sendMessage({
          chatId: target.chatId,
          text: 'Working on it…',
          messageThreadId: topicOf(target),
          replyToMessageId,
          replyMarkup: buildStopKeyboard(s.stopToken)
        })
        .catch(() => null)
      if (!msg) {
        return undefined
      }
      const ref = { chatId: target.chatId, messageId: msg.message_id }
      s.statusRef = ref
      if (s.active) {
        await stateStore.addMessageToThread(s.accountId, s.externalId, msg.message_id)
      }
      return ref
    },
    updateStatus: async (s, text) => {
      const ref = s.statusRef
      if (ref) {
        const replyMarkup = buildStopKeyboard(s.stopToken)
        await s.meta.client.editMessageText({ ...ref, text, replyMarkup }).catch(() => undefined)
      }
    },
    removeStatus: async (botId, ref, meta) => {
      const client = meta?.client ?? getClient?.(botId) ?? null
      if (!client) {
        return
      }
      if (await client.deleteMessage(ref).then(() => true, isPermanentDeleteError)) {
        await stateStore
          .removePendingStatusMessage(botId, ref.chatId, ref.messageId)
          .catch(() => undefined)
      }
    },
    persistStatus: (s, ref) =>
      stateStore
        .savePendingStatusMessage(s.accountId, {
          externalId: s.externalId,
          ...ref,
          deliveryIds: [...s.deliveryIds],
          createdAt: s.startedAt
        })
        .catch(() => undefined),
    listPersistedStatuses: (botId) =>
      stateStore
        .listPendingStatusMessages(botId)
        .map((e) => ({ statusRef: e, deliveryIds: e.deliveryIds }))
  })
  return ui
}

export async function finishTelegramTurns(
  ui: TelegramTurnUi,
  externalId: string,
  count: number,
  deliveryIds?: readonly string[]
): Promise<TelegramTurnSlot | undefined> {
  if (deliveryIds?.length) {
    const ids = new Set(deliveryIds)
    const matched = (ui.turns.get(externalId) ?? []).filter((s) =>
      s.deliveryIds.some((id) => ids.has(id))
    )
    if (matched.length > 0) {
      let first: TelegramTurnSlot | undefined
      for (const slot of matched) {
        if (ui.trimSlotDeliveries(slot, ids)) {
          await ui.persist(slot)
          first ??= slot
        } else {
          const finished = await ui.finishSlot(externalId, slot)
          first ??= finished
        }
      }
      return first
    }
  }
  const first = await ui.finishSlot(externalId)
  for (let i = 1; i < count; i += 1) {
    await ui.finishSlot(externalId)
  }
  return first
}

/** Closes admitted slots for one conversation and clears their 👀 without touching newer messages. */
export async function finishAdmittedTelegramTurns(params: {
  ui: TelegramTurnUi
  ackReactions: ConnectorAckReactions<{ chatId: number; messageId: number }>
  client: TelegramBotApiClient | null
  botId: string
  externalId: string
}): Promise<void> {
  const { ui, ackReactions, client, botId, externalId } = params
  const queue = ui.turns.get(externalId) ?? []
  const kept = queue.filter((s) => !s.meta.admitted)
  const retired = queue.filter((s) => s.meta.admitted)
  if (kept.length > 0) {
    ui.turns.set(externalId, kept)
  } else {
    ui.turns.delete(externalId)
  }
  const retiredIds = retired.flatMap((s) => s.deliveryIds)
  // Snapshot ack reactions before awaiting deletes so messages arriving meanwhile keep 👀.
  const clearAcks = kept.length
    ? ackReactions.clear(botId, retiredIds)
    : ackReactions.clearConversation(botId, externalId)
  await Promise.all([
    ...retired.map((slot) =>
      client ? ui.retireSlot(slot) : Promise.resolve(ui.stopSlot(slot, true))
    ),
    clearAcks
  ])
}

/** Sweeps pre-restart status messages out-of-band, single-flight per bot. */
export async function sweepTelegramOrphanStatuses(params: {
  sweeping: Map<string, object>
  stateStore: TelegramStateStore
  ui: TelegramTurnUi
  botId: string
  journal: ConnectorReplyJournal | null
}): Promise<void> {
  const { sweeping, stateStore, ui, botId, journal } = params
  if (sweeping.has(botId)) {
    return
  }
  const token = {}
  const alive = () => sweeping.get(botId) === token
  sweeping.set(botId, token)
  try {
    await stateStore.load().catch(() => undefined)
    if (!alive()) {
      return
    }
    await ui.sweepOrphans(
      botId,
      journal ?? { read: async () => [] },
      telegramReplyAccount(botId),
      alive
    )
  } catch {
    // Transient failures stay persisted for the next drain.
  } finally {
    if (alive()) {
      sweeping.delete(botId)
    }
  }
}

/** Handles turn-ended fallback delivery, drain, and slot/ack cleanup for one Telegram conversation. */
export async function settleTelegramTurnEnd(params: {
  ui: TelegramTurnUi
  ackReactions: ConnectorAckReactions<{ chatId: number; messageId: number }>
  retryTimers: Map<string, ReturnType<typeof setTimeout>>
  stateStore: TelegramStateStore
  client: TelegramBotApiClient | null
  target: TelegramConversationTarget
  bot: Bot | null
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
  hasJournal: boolean
  drainReplies: (botId: string) => Promise<void>
}): Promise<void> {
  const { ui, ackReactions, retryTimers, target, event } = params
  const { externalId } = event.conversation
  const { telegramBotId } = target
  const fallbackDelivered = await handleTelegramTurnEndReply({
    client: params.client,
    stateStore: params.stateStore,
    target,
    bot: params.bot,
    event,
    clearAckForTurnEnd: (botId, extId, deliveryId) =>
      deliveryId
        ? ackReactions.clear(botId, [deliveryId])
        : ackReactions.clearConversation(botId, extId, true)
  })
  const head = ui.turns.get(externalId)?.[0]
  const headIdsBefore = head ? [...head.deliveryIds] : []
  await params.drainReplies(telegramBotId)
  // Same head means the drain answered nothing here; otherwise the head is the next queued message.
  // While a retry waits, the reply may still be owed, and its retry closes this slot itself.
  const drainTrimmed = Boolean(head && headIdsBefore.some((id) => !head.deliveryIds.includes(id)))
  if (
    head &&
    ui.turns.get(externalId)?.[0] === head &&
    !drainTrimmed &&
    !retryTimers.has(telegramBotId)
  ) {
    const clearAck = !fallbackDelivered && !(event.stateOnly && params.hasJournal)
    const endedId =
      event.answerDeliveryId && head.deliveryIds.includes(event.answerDeliveryId)
        ? event.answerDeliveryId
        : undefined
    if (endedId && ui.trimSlotDeliveries(head, new Set([endedId]))) {
      await ui.persist(head)
      if (clearAck) {
        void ackReactions.clear(telegramBotId, [endedId]).catch(() => undefined)
      }
    } else {
      await ui.finishSlot(externalId)
      if (clearAck) {
        void ackReactions.clear(telegramBotId, head.deliveryIds).catch(() => undefined)
      }
    }
  }
}
