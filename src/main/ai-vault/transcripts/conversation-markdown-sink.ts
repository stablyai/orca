import { isKnownHarnessInjectedUserTurnText } from '../../../shared/agent-session/journal/harness-injected-user-turns'
import type { ConversationMarkdownTurn } from '../../../shared/native-chat/transcript/conversation-markdown'
import type { DecodedSessionMessage } from './session-decoded-message'
import type { TranscriptMessageSink } from './session-transcript-consumers'

export function markdownTurn({
  role,
  blocks
}: DecodedSessionMessage): ConversationMarkdownTurn | null {
  if (role !== 'user' && role !== 'assistant') {
    return null
  }
  const text = blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : [])).join('\n')
  return text.trim() && !(role === 'user' && isKnownHarnessInjectedUserTurnText(text))
    ? { role, text }
    : null
}

export function incompleteConversation(): never {
  throw new Error('The full conversation is unavailable.')
}

export function createMarkdownTurnSink(turns: ConversationMarkdownTurn[]): TranscriptMessageSink {
  return {
    active: true,
    pushDisplayMessage(message) {
      const turn = markdownTurn(message)
      if (turn) {
        turns.push(turn)
      }
    },
    push({ role, text, textTruncated }) {
      if (role === 'tool') {
        return
      }
      if (textTruncated) {
        incompleteConversation()
      }
      if (role !== 'user' || !isKnownHarnessInjectedUserTurnText(text)) {
        turns.push({ role, text })
      }
    },
    reset() {
      turns.length = 0
    },
    markIncomplete: incompleteConversation,
    invalidRecord: incompleteConversation
  }
}
