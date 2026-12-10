import type { NativeChatSendClassification } from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'

export {
  NATIVE_CHAT_REPLY_EXCERPT_MAX,
  nativeChatReplyExcerpt,
  nativeChatReplyQuoteOf,
  withNativeChatReplyContext
} from '../../../../../../shared/native-chat/input/quotes/native-chat-reply-quote'

/** Whether a terminal chat's send carries the selected reply's quote: only a message does. A command,
 *  the chat's own or the agent's, is typed as-is and keeps the reply for the next message; so is a
 *  slash-like token sent alone, which the terminal types as a command. With images it is a message. */
export function nativeChatSendCarriesReply(
  classification: NativeChatSendClassification,
  imageCount: number
): boolean {
  return classification === 'chat' || (classification === 'unknown-token' && imageCount > 0)
}
