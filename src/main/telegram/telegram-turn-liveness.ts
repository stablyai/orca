// Liveness and seam-watch helpers for Telegram active turn slots (no wall-clock expiry).
import { chatIsIdle } from '../external-conversations/external-conversation-chat'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConnectorStartInput } from '../external-conversations/external-conversation-types'
import { asLocalBridge } from '../external-conversations/external-conversation-watch-audiences'
import type { TelegramRoutedMessage } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildStopKeyboard, telegramReplyAccount } from './telegram-bridge-delivery'
import type { TurnSlot } from './telegram-bridge-slots'

export type TurnLiveness = 'running' | 'idle' | 'gone' | 'aborted'

export function buildTelegramStartInput(
  routed: TelegramRoutedMessage,
  text: string,
  images: readonly string[]
): ConnectorStartInput {
  return {
    agent: routed.bot.agent,
    target: { kind: 'bot', botId: routed.bot.id },
    prompt: text,
    asker: {
      userId: routed.senderId,
      name: routed.senderName,
      role: routed.role,
      place: {
        kind: routed.isDm ? 'direct_message' : 'group_message',
        id: routed.message.chat.title ?? `@${routed.botRef.botUsername}`
      },
      text,
      context: routed.context
    },
    reply: { account: telegramReplyAccount(routed.target.telegramBotId) },
    ...(images.length > 0 ? { images } : {})
  }
}

export async function editTelegramSlotActivity(
  client: TelegramBotApiClient,
  slot: TurnSlot | undefined,
  text: string | undefined,
  now: number,
  throttleMs = 3_000
): Promise<void> {
  if (!slot?.statusMessageId || now - slot.lastEditedAt < throttleMs) {
    return
  }
  slot.lastEditedAt = now
  await client
    .editMessageText({
      chatId: slot.target.chatId,
      messageId: slot.statusMessageId,
      text: text || 'Working on it…',
      replyMarkup: buildStopKeyboard(slot.shortTurnId)
    })
    .catch(() => undefined)
}

export function watchTelegramSeam(
  seam: ExternalConversationSeam | null,
  host: ExternalConversationHost,
  onEvent: (event: ConversationEvent | ConversationSnapshot) => void,
  onAbort: () => void
): (() => void) | null {
  if (!seam || seam.signal?.aborted) {
    return null
  }
  const release = seam.watch(asLocalBridge(host), onEvent)
  seam.signal?.addEventListener('abort', onAbort, { once: true })
  return () => {
    seam.signal?.removeEventListener('abort', onAbort)
    release()
  }
}

export function checkTelegramTurnLiveness(
  seam: ExternalConversationSeam | null,
  host: ExternalConversationHost,
  externalId: string,
  admitted: boolean | undefined
): TurnLiveness {
  if (!seam || seam.signal?.aborted) {
    return 'aborted'
  }
  const chatHost = admitted ? host.chat : undefined
  if (!chatHost || !seam.linkedChat) {
    return 'running'
  }
  const linked = seam.linkedChat({ source: 'telegram', externalId })
  const chat = linked ? chatHost.current() : null
  if (!linked || !chat || !chat.deps.store.getConversation(linked.sessionId)) {
    return 'gone'
  }
  return !chatIsIdle(chat, linked.sessionId) || seam.conversationTurn?.(chatHost, linked.sessionId)
    ? 'running'
    : 'idle'
}
