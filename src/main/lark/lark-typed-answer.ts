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
import type { LarkRoutedMessage } from './lark-router-types'

export async function answerLarkByTyping(input: {
  routed: LarkRoutedMessage
  client: LarkRestClient
  seam: ExternalConversationSeam
  host: ExternalConversationHost
  router: LarkRouter
}): Promise<boolean> {
  const { routed, client, router } = input
  const { app, bot, event, text } = routed
  // A group message outside a topic opens a new one, which shows no question yet.
  const containerId = routed.isGroup ? routed.existingThreadId : (event.threadId ?? event.chatId)
  if (!containerId) {
    return false
  }
  // A topic's messages reply to its first one, and outside a topic a group's must reply to the card.
  const topicRoot = event.threadId ? event.rootId : undefined
  const mustReply = routed.isGroup && !event.threadId
  return answerByTyping({
    ...input,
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
      (event.parentId
        ? event.parentId === card.openMessageId || event.parentId === topicRoot
        : !mustReply) &&
      canActOnLocalConversation(bot, 'lark', app.appId, app.ownerOpenId, event.senderOpenId),
    retire: (cards, why) => retireLarkPrompts(client, cards, why),
    say: (notice) => replyLarkNote(client, event.messageId, notice)
  })
}
