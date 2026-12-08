// The words a reply sends: a quote of the message it answers, written for the agent, and how the
// app reads that quote back out of sent text.

import type { NativeChatReplyTarget } from './native-chat-reply-target'
import type { NativeChatSendClassification } from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import {
  NATIVE_CHAT_OWN_REPLY_HEAD,
  nativeChatReplyQuoteOf
} from '../../../../../../shared/native-chat/input/quotes/native-chat-reply-quote'

export { nativeChatReplyQuoteOf }

/** Quote length: enough to identify the message without resending it. */
export const NATIVE_CHAT_REPLY_EXCERPT_MAX = 500

/** The message's own words: an earlier reply's quote and markdown markers are left out. */
function nativeChatReplyOwnWords(text: string): string {
  const own = nativeChatReplyQuoteOf(text)?.rest ?? text
  return own
    .split(/\r?\n/)
    .filter((line) => !/^\s*(```|~~~)/.test(line))
    .map((line) => line.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+)/, ''))
    .join('\n')
    .trim()
}

/** The message's own words up to the cap, counted in characters; a cut one ends in "…" within it. */
export function nativeChatReplyExcerpt(text: string): string {
  const trimmed = nativeChatReplyOwnWords(text)
  const characters = Array.from(trimmed)
  if (characters.length <= NATIVE_CHAT_REPLY_EXCERPT_MAX) {
    return trimmed
  }
  return `${characters
    .slice(0, NATIVE_CHAT_REPLY_EXCERPT_MAX - 1)
    .join('')
    .trimEnd()}…`
}

/** The text a reply sends: a quote of the message it answers, written for the agent, then the user's words. */
export function withNativeChatReplyContext(
  text: string,
  target: Pick<NativeChatReplyTarget, 'author' | 'excerpt' | 'agentLabel'> | null,
  agentLabel: string
): string {
  if (!target) {
    return text
  }
  const quoted = target.excerpt
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
  const head =
    target.author === 'agent'
      ? `> Replying to the earlier message from ${target.agentLabel ?? agentLabel}:`
      : NATIVE_CHAT_OWN_REPLY_HEAD
  const body = text.trim()
  return body ? `${head}\n${quoted}\n\n${text}` : `${head}\n${quoted}`
}

/** Whether a terminal chat's send carries the selected reply's quote: only a message does. A command,
 *  the chat's own or the agent's, is typed as-is and keeps the reply for the next message; so is a
 *  slash-like token sent alone, which the terminal types as a command. With images it is a message. */
export function nativeChatSendCarriesReply(
  classification: NativeChatSendClassification,
  imageCount: number
): boolean {
  return classification === 'chat' || (classification === 'unknown-token' && imageCount > 0)
}
