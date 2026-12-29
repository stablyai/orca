import { noteConnectorPost } from '../external-conversations/connector-post-note'
import type { SentPost } from '../external-conversations/external-conversation-types'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { isPrivateTelegramChatId, parseTelegramConversationExternalId } from './telegram-addressing'
import type { TelegramMessage } from './telegram-api-types'
import { TELEGRAM_MAX_MESSAGE_CHARS } from './telegram-format'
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

/** The posts before `message`; one its Reply quotes whole is noted as read. */
export const telegramPostsBefore = (
  stateStore: Pick<TelegramStateStore, 'postsBefore'>,
  telegramBotId: string,
  { chat, message_id, quote, ...message }: TelegramMessage
): SentPost[] =>
  stateStore.postsBefore(telegramBotId, chat.id, message_id).map((post) => {
    const reply = message.reply_to_message?.message_id === post.messageId && !quote
    const whole = reply && post.text.length < TELEGRAM_MAX_MESSAGE_CHARS
    return whole ? { ...post, readWith: String(message_id) } : post
  })
