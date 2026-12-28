import { readLarkOwnerDmContainer } from './lark-owner-dm-key'
import {
  captureLarkOutboundCheck,
  withLarkOutboundGuard,
  LarkOwnerRouteRevoked
} from './lark-outbound-guard'
import type { LarkOwnerDmRoute } from './lark-owner-dm-route'
import { answerByTyping } from '../external-conversations/connector-typed-answer'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { canActOnLocalConversation } from '../local-connectors/sender-role'
import { hasLarkMessageAttachments } from './lark-attachments'
import { buildConnectorAsker, replyLarkNote } from './lark-bridge-delivery'
import {
  larkConversationExternalId,
  larkReplyAccount,
  parseLarkConversationExternalId
} from './lark-message-text'
import { retireLarkPrompts } from './lark-prompt-delivery'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkRoutedMessage } from './lark-router-types'

export async function answerLarkByTyping(input: {
  routed: LarkRoutedMessage
  resolveOwnerDm?: (routed: LarkRoutedMessage) => LarkOwnerDmRoute | null
  client: LarkRestClient | null
  seam: ExternalConversationSeam | null
  host: ExternalConversationHost
  router: LarkRouter
}): Promise<boolean> {
  const { routed, client, seam, router } = input
  const { app, bot, event, text } = routed
  // A group message outside a topic opens a new one, which shows no question yet.
  const containerId = routed.isGroup ? routed.existingThreadId : (event.threadId ?? event.chatId)
  if (!containerId || !client || !seam) {
    return false
  }
  const ownerDm = input.resolveOwnerDm?.(routed)
  const inheritedCheck = captureLarkOutboundCheck()
  const externalId =
    ownerDm?.target?.externalId ?? larkConversationExternalId(app.appId, containerId)
  const quoted = event.parentId && router.promptCards.find(`${app.appId}:${event.parentId}`)
  const quotedRoute = quoted && parseLarkConversationExternalId(quoted.externalId)
  if (
    !routed.isGroup &&
    !event.threadId &&
    !routed.via &&
    quoted &&
    (ownerDm?.target || (quotedRoute && readLarkOwnerDmContainer(quotedRoute.containerId))) &&
    quoted.externalId !== externalId &&
    router.promptCards.awaitingWords(quoted.externalId) === quoted
  ) {
    await replyLarkNote(
      client,
      event.messageId,
      "Couldn't confirm your answer. Check the question in Orca."
    )
    return true
  }
  // Lark marks a topic's plain messages as replies to its first one, whatever stands in between.
  const topicRoot = event.threadId ? event.rootId : undefined
  return answerByTyping({
    ...input,
    seam,
    cards: router.promptCards,
    key: { source: 'lark', externalId },
    deliveryId: event.messageId,
    consumeClosed: Boolean(ownerDm?.target),
    message: {
      text,
      ...(ownerDm ? { validate: ownerDm.validate } : {}),
      asker: buildConnectorAsker(routed),
      reply: {
        account: larkReplyAccount(app.appId, externalId),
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
    retire: async (cards, why) => {
      if (!ownerDm) {
        return retireLarkPrompts(client, cards, why)
      }
      try {
        await withLarkOutboundGuard(
          () => {
            inheritedCheck()
            return ownerDm.validate()
          },
          () => retireLarkPrompts(client, cards, why)
        )
      } catch (error) {
        if (!(error instanceof LarkOwnerRouteRevoked)) {
          throw error
        }
      }
    },
    say: (notice) => replyLarkNote(client, event.messageId, notice)
  })
}
