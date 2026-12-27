import type { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { answerByTyping } from '../external-conversations/connector-typed-answer'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { canActOnLocalConversation } from '../local-connectors/sender-role'
import { getRealReply, stripMention, type TelegramRoutedMessage } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildTelegramStartInput } from './telegram-media'
import { retireTelegramPrompts, type PendingTelegramPrompt } from './telegram-prompt-format'
import type { TelegramStateStore } from './telegram-state-store'

export function answerTelegramByTyping(input: {
  routed: TelegramRoutedMessage
  client: TelegramBotApiClient
  seam: ExternalConversationSeam
  host: ExternalConversationHost
  cards: ConnectorPromptCards<PendingTelegramPrompt>
  deliveryId: string
  stateStore: TelegramStateStore
}): Promise<boolean> {
  const { routed, client, stateStore } = input
  const { bot, botRef, message, senderId } = routed
  // Naming the assistant alone says nothing.
  const text = stripMention(routed.text, botRef.botUsername)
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
      // A reply to something older is about that, such as a question since closed.
      (getRealReply(message)?.message_id ?? card.messageId) >= card.messageId &&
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
        // A reply to the notice belongs to the same conversation.
        .then((sent) =>
          stateStore.addMessageToThread(botRef.telegramBotId, routed.externalId, sent.message_id)
        )
        .catch(() => undefined)
  })
}
