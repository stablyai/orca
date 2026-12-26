import type { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { answerByTyping } from '../external-conversations/connector-typed-answer'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { canActOnLocalConversation } from '../local-connectors/sender-role'
import type { TelegramRoutedMessage } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildTelegramStartInput } from './telegram-media'
import { retireTelegramPrompts, type PendingTelegramPrompt } from './telegram-prompt-format'

export function answerTelegramByTyping(input: {
  routed: TelegramRoutedMessage
  client: TelegramBotApiClient
  seam: ExternalConversationSeam
  host: ExternalConversationHost
  cards: ConnectorPromptCards<PendingTelegramPrompt>
  deliveryId: string
}): Promise<boolean> {
  const { routed, client } = input
  const { bot, botRef, message, senderId, text } = routed
  const { asker, reply } = buildTelegramStartInput(routed, text, [])
  return answerByTyping({
    ...input,
    key: { source: 'telegram', externalId: routed.externalId },
    message: { text, asker, reply },
    // A caption is no answer, as its file would be lost; nor are words the person did not type.
    mayAnswer: (card) =>
      message.text !== undefined &&
      !message.via_bot &&
      !message.forward_origin &&
      message.message_id > card.messageId &&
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
