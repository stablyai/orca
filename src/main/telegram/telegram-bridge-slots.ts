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
  statusMessageId?: number
  typingTimer?: ReturnType<typeof setTimeout>
}
export type TelegramTurnSlot = ActiveTurnSlot<TelegramSlotMeta, TelegramStatusRef>
export type TelegramTurnUi = LocalTurnUi<TelegramSlotMeta, TelegramStatusRef>

const isPermDeleteErr = (err: unknown): boolean =>
  err instanceof TelegramApiError &&
  err.kind !== 'rate_limit' &&
  err.kind !== 'network' &&
  (err.httpStatus === 400 || err.httpStatus === 403 || err.httpStatus === 404)

async function deleteStatus(
  client: TelegramBotApiClient | null,
  stateStore: TelegramStateStore,
  botId: string,
  ref: TelegramStatusRef
): Promise<void> {
  if (!client) {
    return
  }
  try {
    await client.deleteMessage(ref)
  } catch (error) {
    if (!isPermDeleteErr(error)) {
      return
    }
  }
  await stateStore.removePendingStatusMessage(botId, ref.messageId).catch(() => undefined)
}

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
      s.meta.statusMessageId = msg.message_id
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
    removeStatus: (botId, ref, meta) =>
      deleteStatus(meta?.client ?? getClient?.(botId) ?? null, stateStore, botId, ref),
    persistStatus: ({ accountId, externalId, statusRef, deliveryIds, createdAt }) =>
      stateStore
        .savePendingStatusMessage(accountId, { externalId, ...statusRef, deliveryIds, createdAt })
        .catch(() => undefined),
    listPersistedStatuses: (botId, extId) =>
      stateStore.listPendingStatusMessages(botId, extId).map((e) => ({
        accountId: botId,
        externalId: e.externalId,
        statusRef: { chatId: e.chatId, messageId: e.messageId },
        deliveryIds: e.deliveryIds,
        createdAt: e.createdAt
      }))
  })
  return ui
}

export async function finishTelegramTurns(
  ui: TelegramTurnUi,
  stateStore: TelegramStateStore,
  client: TelegramBotApiClient,
  botId: string,
  externalId: string,
  count: number,
  deliveryIds?: readonly string[]
): Promise<TelegramTurnSlot | undefined> {
  const first = await ui.finishSlot(externalId)
  for (let i = 1; i < count; i += 1) {
    await ui.finishSlot(externalId)
  }
  const answered = new Set(deliveryIds ?? [])
  for (const e of answered.size ? stateStore.listPendingStatusMessages(botId, externalId) : []) {
    if (e.deliveryIds.some((id) => answered.has(id))) {
      await deleteStatus(client, stateStore, botId, e)
    }
  }
  return first
}
