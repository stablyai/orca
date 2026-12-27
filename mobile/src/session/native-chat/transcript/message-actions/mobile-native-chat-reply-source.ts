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

export function findReplySource(
  rows: readonly NativeChatMessage[],
  hasMore: boolean | undefined,
  messageId: string,
  quote: MobileNativeChatReplyQuote,
  sourceMessageId: string | undefined
): NativeChatMessage | null | undefined {
  const replyIndex = rows.findIndex((message) => message.id === messageId)
  if (replyIndex === -1) {
    return null
  }
  const earlier = rows.slice(0, replyIndex)
  if (sourceMessageId) {
    const exact = earlier.find((message) => message.id === sourceMessageId)
    return exact ?? (hasMore ? undefined : null)
  }
  if (!quote.excerpt) {
    return null
  }
  const role = quote.author === 'agent' ? 'assistant' : 'user'
  const candidates = earlier.filter(
    (message) => message.role === role && mobileNativeChatReplyExcerpt(message) === quote.excerpt
  )
  // The wire excerpt has no identity. An older page could contain a second match.
  return candidates.length > 1 ? null : hasMore ? undefined : candidates[0]
}
