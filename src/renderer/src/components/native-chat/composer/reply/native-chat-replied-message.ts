import { createContext } from 'react'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  nativeChatReplyExcerpt,
  nativeChatReplyQuoteOf,
  withNativeChatReplyContext
} from '@/store/native-chat/replies/native-chat-reply-quote'
import { nativeChatRowCopyText } from '../../messages/actions/native-chat-message-copy-text'
import type { NativeChatReplyQuote } from './NativeChatReplyQuoteChip'

/** A sent reply's quote and the message carrying it. */
export type NativeChatSentQuote = {
  replyId: string
  quote: Pick<NativeChatReplyQuote, 'author' | 'excerpt'>
}

/** Shows the message a sent reply quotes; null where the transcript can't jump. */
export const NativeChatShowQuotedContext = createContext<
  ((sent: NativeChatSentQuote, options: { focus: boolean }) => void) | null
>(null)

/** The nearest message above the reply whose quote reads the same. Sent text names no message id. */
export function nativeChatRepliedMessageId(
  messages: readonly NativeChatMessage[],
  { replyId, quote }: NativeChatSentQuote
): string | null {
  if (!quote.excerpt) {
    return null
  }
  const role = quote.author === 'agent' ? 'assistant' : 'user'
  const replyIndex = messages.findIndex((message) => message.id === replyId)
  const end = replyIndex === -1 ? messages.length : replyIndex
  for (let index = end - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.role !== role || message.from) {
      continue
    }
    const excerpt = nativeChatReplyExcerpt(nativeChatRowCopyText(message))
    const sent = withNativeChatReplyContext('', { author: quote.author, excerpt }, 'agent')
    if (nativeChatReplyQuoteOf(sent)?.excerpt === quote.excerpt) {
      return message.id
    }
  }
  return null
}
