import { noteConnectorPost } from '../external-conversations/connector-post-note'
import type { SentPost } from '../external-conversations/external-conversation-types'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { isPrivateTelegramChatId, parseTelegramConversationExternalId } from './telegram-addressing'
import type { TelegramStateStore } from './telegram-state-store'

/** Notes a post in its conversation's chat. The answer to one in a private chat may open a topic of
 *  its own, so that chat's posts are remembered until the person writes again. */
export async function noteTelegramPost(
  stateStore: Pick<TelegramStateStore, 'rememberPost'>,
  externalId: string,
  messageId: number | undefined,
  sent: SentPost
): Promise<void> {
  const target = parseTelegramConversationExternalId(externalId)
  const post = { ...sent, text: redactPostText(sent.text) }
  if (target?.kind === 'dm' && isPrivateTelegramChatId(target.chatId) && messageId !== undefined) {
    await stateStore
      .rememberPost(target.telegramBotId, target.chatId, { ...post, messageId })
      .catch((error: unknown) => console.warn('[telegram] could not remember a post', error))
  }
  await noteConnectorPost({ source: 'telegram', externalId }, post)
}
