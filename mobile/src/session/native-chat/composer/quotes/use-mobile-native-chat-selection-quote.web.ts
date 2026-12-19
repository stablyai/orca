import { useSyncExternalStore } from 'react'
import { readNativeChatQuotableSelection } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import { selectedReplyId } from '../../transcript/message-actions/mobile-native-chat-reply-selection'
import type { MobileNativeChatSelectionQuote } from './use-mobile-native-chat-selection-quote'

export type { MobileNativeChatSelectionQuote } from './use-mobile-native-chat-selection-quote'

// Read only when the selection changes, not per render: the text depends on layout, and the tab's
// own mount can squeeze the transcript to zero height, which blanks it and unmounts the tab again.
let quote: MobileNativeChatSelectionQuote | null = null
let subscriberCount = 0

function subscribe(onChange: () => void): () => void {
  const update = () => {
    const next = readQuote()
    // The same passage keeps its snapshot, so a handle nudge that changes nothing redraws nothing.
    if (next?.text !== quote?.text || next?.replyId !== quote?.replyId) {
      quote = next
    }
    onChange()
  }
  subscriberCount += 1
  update()
  document.addEventListener('selectionchange', update)
  return () => {
    document.removeEventListener('selectionchange', update)
    subscriberCount -= 1
    // Unwatched selection changes never reach the cache, so a later mount must not render it.
    if (subscriberCount === 0) {
      quote = null
    }
  }
}

function readQuote(): MobileNativeChatSelectionQuote | null {
  const selected = readNativeChatQuotableSelection(document.body)
  return selected ? { text: selected.text, replyId: selectedReplyId(selected.source) } : null
}

/** The agent-reply passage the page's selection holds, as desktop's Add to chat reads it; null otherwise. */
export function useMobileNativeChatSelectionQuote(): MobileNativeChatSelectionQuote | null {
  return useSyncExternalStore(subscribe, () => quote)
}

/** Once the passage is acted on, the system selection bar and the tab go with it. */
export function clearMobileNativeChatSelection(): void {
  document.getSelection()?.removeAllRanges()
}
