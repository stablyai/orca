import { createContext } from 'react'
import {
  nativeChatReplyExcerpt,
  type nativeChatReplyQuoteOf
} from '../../../../../../src/shared/native-chat/input/quotes/native-chat-reply-quote'
import { nativeChatMessageCopyText } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { NATIVE_CHAT_STREAMING_ID } from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-streaming'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

export type MobileNativeChatReplyQuote = NonNullable<ReturnType<typeof nativeChatReplyQuoteOf>>

export const MobileNativeChatReplySourceContext = createContext<
  ((messageId: string, quote: MobileNativeChatReplyQuote, sourceMessageId?: string) => void) | null
>(null)

export function mobileNativeChatReplyExcerpt(message: NativeChatMessage): string {
  if (
    (message.role !== 'assistant' && (message.role !== 'user' || message.from)) ||
    message.id === NATIVE_CHAT_STREAMING_ID ||
    message.state === 'running' ||
    message.pendingSend ||
    message.deliveryState ||
    message.queued ||
    message.unreadSteer ||
    message.unsent ||
    message.awaitsRetry ||
    message.stoppedBeforeStart
  ) {
    return ''
  }
  return nativeChatReplyExcerpt(nativeChatMessageCopyText(message))
}
