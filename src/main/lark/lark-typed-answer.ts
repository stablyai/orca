import { answerByTyping } from '../external-conversations/connector-typed-answer'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { canActOnLocalConversation } from '../local-connectors/sender-role'
import { hasLarkMessageAttachments } from './lark-attachments'
import { buildConnectorAsker, replyLarkNote } from './lark-bridge-delivery'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { retireLarkPrompts } from './lark-prompt-delivery'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkPendingPrompt, LarkRoutedMessage } from './lark-router-types'

export async function answerLarkByTyping(input: {
  routed: LarkRoutedMessage
  client: LarkRestClient | null
  seam: ExternalConversationSeam | null
  host: ExternalConversationHost
  router: LarkRouter
  onAnswered: (card: LarkPendingPrompt) => void
}): Promise<boolean> {
  const { routed, client, seam, router } = input
  const { app, bot, event, text } = routed
  // A new request in a group has no chat yet, so no question either.
  const containerId = routed.isGroup ? routed.existingThreadId : (event.threadId ?? event.chatId)
  if (!containerId || !client || !seam) {
    return false
  }
  // Lark marks a topic's plain messages as replies to its first one, whatever stands in between.
  const topicRoot = event.threadId ? event.rootId : undefined
  return answerByTyping({
    ...input,
    seam,
    cards: router.promptCards,
    key: { source: 'lark', externalId: larkConversationExternalId(app.appId, containerId) },
    deliveryId: event.messageId,
    message: {
      text,
      asker: buildConnectorAsker(routed),
      reply: {
        account: larkReplyAccount(app.appId),
        ...(app.installationId ? { bindingId: app.installationId } : {})
      }
    },
    // Only what a person typed after the question: no file, forwarded bundle or card.
    mayAnswer: (card) =>
      !routed.via &&
      event.senderType === 'user' &&
      (event.msgType === 'text' || event.msgType === 'post') &&
      !hasLarkMessageAttachments(event.msgType, event.content) &&
      Number(event.createTime) >= Number(card.sentAt) &&
      [undefined, card.openMessageId, topicRoot].includes(event.parentId || undefined) &&
      canActOnLocalConversation(bot, 'lark', app.appId, app.ownerOpenId, event.senderOpenId),
    retire: (cards, why) => {
      cards.forEach(input.onAnswered)
      return retireLarkPrompts(client, cards, why)
    },
    say: (notice) => replyLarkNote(client, event.messageId, notice)
  })
}
