// Telegram adapter over shared LocalTurnUi: typing refresh, liveness check, status message, Stop, and orphan sweep.
import { randomBytes } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { WORKING_TEXT } from '../local-connectors/plan-steps'
import { LocalTurnUi, type ActiveTurnSlot } from '../local-connectors/turn-ui'
import type { TelegramConversationTarget } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildStopKeyboard, telegramReplyAccount } from './telegram-bridge-delivery'
import { handleTelegramTurnEndReply } from './telegram-reply-drain'
import type { TelegramStateStore } from './telegram-state-store'
import { editTelegramStatus } from './telegram-turn-status'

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
  /** Set when the turn it was bound to ended without taking it: its time limit runs from here. */
  waitingSince?: number
  shownText?: string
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
  onGone?: (slot: TelegramTurnSlot) => void | Promise<void>
}): TelegramTurnUi {
  const { stateStore, now, getClient, statusThrottleMs, liveness, onGone } = p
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
    // Activity already comes 3 s apart; an equal gate drops one that lands a millisecond early.
    activityThrottleMs: statusThrottleMs ?? 2_500,
    statusKey: (botId, ref) => `${botId}:${ref.chatId}:${ref.messageId}`,
    onSlotStart: (slot) => {
      const { client, target } = slot.meta
      const sendTyping = () =>
        void client
          .sendChatAction({
            chatId: target.chatId,
            action: 'typing',
            messageThreadId: target.threadId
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
            (slot.turnId === undefined &&
              now() - (slot.meta.waitingSince ?? slot.startedAt) >= MAX_UNBOUND_SLOT_TTL_MS)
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
    },
    postStatus: async (s) => {
      const { client, target, replyToMessageId } = s.meta
      const msg = await client
        .sendMessage({
          chatId: target.chatId,
          text: WORKING_TEXT,
          messageThreadId: target.threadId,
          replyToMessageId,
          replyMarkup: buildStopKeyboard(s.stopToken),
          disableNotification: true
        })
        .catch(() => null)
      if (!msg) {
        return undefined
      }
      const ref = { chatId: target.chatId, messageId: msg.message_id }
      s.statusRef = ref
      s.meta.shownText = WORKING_TEXT
      if (s.active) {
        await stateStore.addMessageToThread(s.accountId, s.externalId, msg.message_id)
      }
      return ref
    },
    updateStatus: editTelegramStatus,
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

/** Takes these messages off the statuses that show them, closing each left with none; the first one
 *  they were on. A message with no status (closed, or from before a restart) touches no other's. */
export async function finishTelegramTurns(
  ui: TelegramTurnUi,
  externalId: string,
  deliveryIds: readonly string[]
): Promise<TelegramTurnSlot | undefined> {
  const ids = new Set(deliveryIds)
  const matched = (ui.turns.get(externalId) ?? []).filter((slot) =>
    slot.deliveryIds.some((id) => ids.has(id))
  )
  for (const slot of matched) {
    await (ui.trimSlotDeliveries(slot, ids) ? ui.persist(slot) : ui.finishSlot(externalId, slot))
  }
  return matched[0]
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

type TurnEndedEvent = Extract<ConversationEvent, { kind: 'turn-ended' }>

/** The messages an ended turn answered; undefined when its journal couldn't be read. */
function endedDeliveries({ answers, adopted, answerDeliveryId }: TurnEndedEvent) {
  const known = answers ?? (adopted ? [] : undefined)
  return known && [...new Set(answerDeliveryId ? [...known, answerDeliveryId] : known)]
}

/** A status kept only while its reply is retried gets a new Stop, shown with its next update: the
 *  old one was the ended turn's. One that a waiting message shares goes on covering that message. */
export function renewEndedTelegramStop(ui: TelegramTurnUi, event: TurnEndedEvent): void {
  const ended = endedDeliveries(event)
  for (const slot of ui.turns.get(event.conversation.externalId) ?? []) {
    if (
      slot.turnId === event.turnId &&
      slot.deliveryIds.every((id) => !ended || ended.includes(id))
    ) {
      ui.stops.delete(`t:${slot.stopToken}`)
      slot.stopToken = randomBytes(4).toString('hex')
      ui.stops.set(`t:${slot.stopToken}`, slot)
      slot.meta.shownText = undefined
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
  event: TurnEndedEvent
  hasJournal: boolean
  drainReplies: (botId: string) => Promise<void>
  now: () => number
}): Promise<void> {
  const { ui, ackReactions, retryTimers, target, event } = params
  const { externalId } = event.conversation
  const { telegramBotId } = target
  const ended = endedDeliveries(event)
  const fallbackDelivered = await handleTelegramTurnEndReply({
    client: params.client,
    stateStore: params.stateStore,
    target,
    bot: params.bot,
    event,
    clearAckForTurnEnd: (botId, extId, deliveryId) => {
      const answered = ended ?? (deliveryId ? [deliveryId] : undefined)
      return answered
        ? ackReactions.clear(botId, answered)
        : ackReactions.clearConversation(botId, extId, true)
    }
  })
  const clearAck = !fallbackDelivered && !(event.stateOnly && params.hasJournal)
  const clearAcks = (ids: readonly string[]) =>
    void (clearAck && ackReactions.clear(telegramBotId, ids).catch(() => undefined))
  if (ended) {
    await params.drainReplies(telegramBotId)
    // While a retry waits, the reply may still be owed, and its retry closes the slot itself.
    if (!retryTimers.has(telegramBotId)) {
      await finishTelegramTurns(ui, externalId, ended)
      clearAcks(ended)
    }
    // A message sent during this turn waits for its own, which its Stop and its time limit then follow.
    for (const slot of ui.turns.get(externalId) ?? []) {
      if (slot.turnId === event.turnId && !slot.deliveryIds.some((id) => ended.includes(id))) {
        slot.turnId = undefined
        slot.meta.waitingSince = params.now()
      }
    }
    return
  }
  // Which messages it answered is unknown, so it is taken to be the oldest one's turn.
  const head = ui.turns.get(externalId)?.[0]
  const headIdsBefore = head ? [...head.deliveryIds] : []
  await params.drainReplies(telegramBotId)
  // Same head means the drain answered nothing here; otherwise the head is the next queued message.
  const drainTrimmed = Boolean(head && headIdsBefore.some((id) => !head.deliveryIds.includes(id)))
  if (
    head &&
    ui.turns.get(externalId)?.[0] === head &&
    !drainTrimmed &&
    !retryTimers.has(telegramBotId)
  ) {
    const { answerDeliveryId } = event
    const headIds =
      answerDeliveryId && head.deliveryIds.includes(answerDeliveryId)
        ? [answerDeliveryId]
        : [...head.deliveryIds]
    await finishTelegramTurns(ui, externalId, headIds)
    clearAcks(headIds)
  }
}
