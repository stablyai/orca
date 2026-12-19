import {
  isTextBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { NATIVE_CHAT_QUOTE_SOURCE_DATASET } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'

const REPLY_ID_ATTRIBUTE = 'data-native-chat-reply-id'

/** A reply's quote marker, naming the reply so the selection's actions can open its sheet. */
export function replyQuoteSourceDataSet(messageId: string): Record<string, string> {
  return { ...NATIVE_CHAT_QUOTE_SOURCE_DATASET, nativeChatReplyId: messageId }
}

export function selectedReplyId(source: Element): string | null {
  return source.getAttribute(REPLY_ID_ATTRIBUTE) || null
}

/**
 * Whether a long press on this row selects its text in place rather than opening its actions sheet.
 * Only the chat page can read the selection to offer Copy, Quote, Reply and the sheet; an agent's
 * reply with nothing to select keeps the sheet, so Fork stays reachable on it.
 */
export function replyLongPressSelectsText(row: {
  platform: string
  role: NativeChatMessage['role']
  fromAgent: boolean
  prose: readonly NativeChatBlock[]
}): boolean {
  return (
    row.platform === 'web' &&
    row.role === 'assistant' &&
    !row.fromAgent &&
    row.prose.some((block) => isTextBlock(block) && block.text.trim() !== '')
  )
}

/** Reply rows that select in place register here, so the selection's ⋯ opens the right sheet. */
export function createReplyActionsRegistry(): {
  register: (messageId: string, open: () => void) => () => void
  open: (messageId: string) => boolean
} {
  const openers = new Map<string, () => void>()
  return {
    register: (messageId, open) => {
      openers.set(messageId, open)
      return () => {
        // A remounted row for the same reply may have registered since.
        if (openers.get(messageId) === open) {
          openers.delete(messageId)
        }
      }
    },
    open: (messageId) => {
      const open = openers.get(messageId)
      open?.()
      return open !== undefined
    }
  }
}
