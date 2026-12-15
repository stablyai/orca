// Telegram adapter over shared LocalTurnUi: typing refresh, status message, 👀 ack removal, Stop, and orphan sweep.
import { LocalTurnUi, type ActiveTurnSlot } from '../local-connectors/turn-ui'
import type { TelegramConversationTarget } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildStopKeyboard } from './telegram-bridge-delivery'
import type { TelegramStateStore } from './telegram-state-store'

export type TelegramStatusRef = { chatId: number; messageId: number }
export type TelegramSlotMeta = {
  client: TelegramBotApiClient
  target: TelegramConversationTarget
  replyToMessageId: number
  typingTimer?: ReturnType<typeof setTimeout>
}
export type TelegramTurnSlot = ActiveTurnSlot<TelegramSlotMeta, TelegramStatusRef>
export type TelegramTurnUi = LocalTurnUi<TelegramSlotMeta, TelegramStatusRef>

const isTransientDeleteErr = (err: unknown): boolean =>
  !(err instanceof TelegramApiError) || err.kind === 'rate_limit' || err.kind === 'network'

export function createTelegramTurnUi(p: {
  stateStore: TelegramStateStore
  now: () => number
  getClient?: (id: string) => TelegramBotApiClient | null
  statusThrottleMs?: number
}): TelegramTurnUi {
  const { stateStore, now, getClient, statusThrottleMs } = p
  const topicOf = (t: TelegramConversationTarget) => (t.kind === 'topic' ? t.threadId : undefined)
  const ui: TelegramTurnUi = new LocalTurnUi<TelegramSlotMeta, TelegramStatusRef>({
    now,
    activityThrottleMs: statusThrottleMs ?? 3_000,
    statusKey: (botId, ref) => `${botId}:${ref.chatId}:${ref.messageId}`,
    ackOn: async ({ client, target, replyToMessageId: messageId }) => {
      await client.setMessageReaction({ chatId: target.chatId, messageId, emoji: '👀' })
      return () =>
        client.setMessageReaction({ chatId: target.chatId, messageId }).then(() => undefined)
    },
    onSlotStart: (slot) => {
      const { client, target } = slot.meta
      const tick = (): void => {
        if (!slot.active) {
          return
        }
        if (now() - slot.startedAt >= 10 * 60_000) {
          return void ui.finishSlot(slot.externalId, slot)
        }
        void client
          .sendChatAction({
            chatId: target.chatId,
            action: 'typing',
            messageThreadId: topicOf(target)
          })
          .catch(() => undefined)
        slot.meta.typingTimer = setTimeout(tick, 4_500)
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
      if (s.statusRef) {
        await s.meta.client
          .editMessageText({
            ...s.statusRef,
            text,
            replyMarkup: buildStopKeyboard(s.stopToken)
          })
          .catch(() => undefined)
      }
    },
    removeStatus: async (botId, ref, meta) => {
      const client = meta?.client ?? getClient?.(botId) ?? null
      if (!client) {
        return
      }
      try {
        await client.deleteMessage(ref)
      } catch (error) {
        if (isTransientDeleteErr(error)) {
          return
        }
      }
      await stateStore.removePendingStatusMessage(botId, ref.messageId).catch(() => undefined)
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
  count: number
): Promise<TelegramTurnSlot | undefined> {
  const first = await ui.finishSlot(externalId)
  for (let i = 1; i < count; i += 1) {
    await ui.finishSlot(externalId)
  }
  return first
}
