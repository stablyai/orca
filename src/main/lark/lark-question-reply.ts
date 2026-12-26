import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { answerCardReply } from '../external-conversations/answer-card-reply'
import { canActOnLocalConversation } from '../local-connectors/sender-role'
import { replyLarkText } from './lark-bridge-delivery'
import type { LarkBridgeDeps } from './lark-bridge-types'
import { retireLarkPrompts } from './lark-prompt-delivery'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'

export async function answerLarkReply(
  routed: LarkRoutedMessage,
  client: LarkRestClient,
  seam: ExternalConversationSeam,
  deps: LarkBridgeDeps
): Promise<boolean> {
  const { app, event, bot, text } = routed
  if (!event.parentId) {
    return false
  }
  const cards = deps.getRouter().promptCards
  const card = cards.findReply(
    (c) =>
      c.appId === app.appId &&
      c.openMessageId === event.parentId &&
      (c.chatId === event.chatId ||
        (!routed.isGroup && !c.isGroup && c.chatId === event.senderOpenId))
  )
  if (!card && !deps.stateStore.wasQuestionCard(app.appId, event.parentId)) {
    return false
  }
  return answerCardReply({
    source: 'lark',
    seam,
    host: deps.host,
    cards,
    card,
    text: event.msgType === 'text' || event.msgType === 'post' ? text : '',
    allowed:
      !routed.via &&
      event.senderType === 'user' &&
      canActOnLocalConversation(bot, 'lark', app.appId, app.ownerOpenId, event.senderOpenId),
    retire: (items, why) => retireLarkPrompts(client, items, why),
    notify: (notice) => replyLarkText(client, event.messageId, notice)
  })
}
