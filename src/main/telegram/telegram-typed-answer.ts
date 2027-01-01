import type { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { answerByTyping } from '../external-conversations/connector-typed-answer'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { canActOnLocalConversation } from '../local-connectors/sender-role'
import { getRealReply, hasWordsOfItsOwn, type TelegramRoutedMessage } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { telegramDeliveryId } from './telegram-bridge-slots'
import { telegramTextWithLinks } from './telegram-linked-text'
import { buildTelegramStartInput } from './telegram-media'
import { retireTelegramPrompts, type PendingTelegramPrompt } from './telegram-prompt-format'

export async function answerTelegramByTyping(input: {
  routed: TelegramRoutedMessage
  client: TelegramBotApiClient | null
  seam: ExternalConversationSeam | null
  host: ExternalConversationHost
  cards: ConnectorPromptCards<PendingTelegramPrompt>
}): Promise<boolean> {
  const { routed, client, seam } = input
  if (!client || !seam) {
    return false
  }
  const { bot, botRef, message, senderId } = routed
  const hasText = message.text !== undefined
  // Naming the assistant alone says nothing.
  const text =
    hasText && hasWordsOfItsOwn(message, botRef)
      ? telegramTextWithLinks(message, botRef.botUsername)
      : ''
  const { asker, reply } = buildTelegramStartInput(routed, text, [])
  const replied = getRealReply(message)
  return answerByTyping({
    ...input,
    seam,
    key: { source: 'telegram', externalId: routed.externalId },
    deliveryId: telegramDeliveryId(botRef.telegramBotId, message.chat.id, message.message_id),
    message: { text, asker, reply },
    // A caption is no answer, as its file would be lost; nor are words no person typed.
    mayAnswer: (card) =>
      !message.from?.is_bot &&
      hasText &&
      !message.via_bot &&
      !message.forward_origin &&
      message.message_id > card.messageId &&
      // A reply to anything else is about that, such as a question since closed.
      (replied
        ? replied.message_id === card.messageId
        : !message.quote && !message.external_reply) &&
      canActOnLocalConversation(
        bot,
        'telegram',
        botRef.telegramBotId,
        botRef.ownerUserId,
        senderId
      ),
    retire: (cards, why) => retireTelegramPrompts(client, cards, why),
    say: (notice) =>
      client
        .sendMessage({
          chatId: message.chat.id,
          text: notice,
          messageThreadId: routed.target.kind === 'topic' ? routed.target.threadId : undefined,
          replyToMessageId: message.message_id
        })
        .catch(() => undefined)
  })
}
