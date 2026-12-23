import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'

/** What a voice turn sent: its words, and the newest user message the transcript held at the time. */
export type MobileVoiceCallTurn = { text: string; after: string | null }

export type MobileVoiceCallReply = {
  /** The last reply row, which shows Stop while the reply is read. */
  id: string
  markdown: string
  /** A newer user message followed, so this reply can't grow. */
  closed: boolean
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

export function lastUserMessageId(messages: readonly NativeChatMessage[]): string | null {
  return messages.findLast((message) => message.role === 'user')?.id ?? null
}

/**
 * The assistant's words answering this turn's own message, never an earlier turn's or another
 * sender's. Null until the sent message has landed and something answers it.
 */
export function voiceCallReply(
  messages: readonly NativeChatMessage[],
  turn: MobileVoiceCallTurn
): MobileVoiceCallReply | null {
  // A trimmed history can drop the anchor; the text match below still has to hold.
  const anchor = messages.findIndex((message) => message.id === turn.after)
  const said = collapse(turn.text)
  const sent = messages.findIndex(
    (message, index) =>
      index > anchor &&
      message.role === 'user' &&
      collapse(nativeChatMessageCopyText(message)).includes(said)
  )
  if (sent === -1) {
    return null
  }
  const later = messages.slice(sent + 1)
  const next = later.findIndex((message) => message.role === 'user')
  const replies = (next === -1 ? later : later.slice(0, next)).filter(
    (message) => message.role === 'assistant'
  )
  const last = replies.at(-1)
  if (!last) {
    return null
  }
  return {
    id: last.id,
    markdown: replies
      .map((message) => nativeChatMessageCopyText(message))
      .filter(Boolean)
      .join('\n\n'),
    closed: next !== -1
  }
}
