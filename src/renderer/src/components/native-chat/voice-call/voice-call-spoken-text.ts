import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { detectSpokenLanguage } from './voice-call-language'

// About 45 seconds of speech; the rest stays readable in the chat.
export const VOICE_CALL_MAX_SPOKEN_CHARS = 700

/** Markdown read aloud as prose: code, links' targets, tables and markup are dropped. */
export function stripMarkdownForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/<[^>\n]+>/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(?:[-*_]\s*){3,}$/, '')
        .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
        .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/, '')
        .replace(/\s*\|\s*/g, ', ')
        .replace(/(\*\*|__|~~|\*|_)(\S(?:.*?\S)?)\1/g, '$2')
        .trim()
        .replace(/^,\s*|,\s*$/g, '')
    )
    .filter((line) => line !== '')
    .map((line) => (/[.!?:;…]$/.test(line) ? line : `${line}.`))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Cut at the last sentence end that fits, so speech never stops mid-word. */
export function trimForSpeech(text: string, maxChars = VOICE_CALL_MAX_SPOKEN_CHARS): string {
  if (text.length <= maxChars) {
    return text
  }
  const head = text.slice(0, maxChars)
  const sentenceEnd = Math.max(
    head.lastIndexOf('. '),
    head.lastIndexOf('! '),
    head.lastIndexOf('? ')
  )
  if (sentenceEnd > maxChars / 3) {
    return head.slice(0, sentenceEnd + 1)
  }
  const wordEnd = head.lastIndexOf(' ')
  return `${head.slice(0, wordEnd > 0 ? wordEnd : maxChars)}…`
}

/** What to say back: the assistant text answering the caller's message, up to the next user message. */
export function voiceCallReplyText(
  messages: readonly NativeChatMessage[],
  sentMessageId: string
): string {
  const sentAt = messages.findIndex((message) => message.id === sentMessageId)
  if (sentAt === -1) {
    return ''
  }
  const after = messages.slice(sentAt + 1)
  const nextUser = after.findIndex((message) => message.role === 'user')
  const text = (nextUser === -1 ? after : after.slice(0, nextUser))
    .filter((message) => message.role === 'assistant')
    .flatMap((message) => message.blocks)
    .map((block) => (block.type === 'text' ? block.text : ''))
    .filter((blockText) => blockText.trim() !== '')
    .join('\n\n')
  return trimForSpeech(stripMarkdownForSpeech(text))
}

const CHAT_LANGUAGE_MESSAGES = 6

/** The language the chat has lately been written in, for a reply too short to tell on its own. */
export function voiceCallChatLanguage(messages: readonly NativeChatMessage[]): string | null {
  const recent = messages
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .slice(-CHAT_LANGUAGE_MESSAGES)
    .flatMap((message) => message.blocks)
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')
  return detectSpokenLanguage(stripMarkdownForSpeech(recent))
}
