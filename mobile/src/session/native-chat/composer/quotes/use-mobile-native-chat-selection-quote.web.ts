import { useSyncExternalStore, type RefObject } from 'react'
import { readNativeChatQuotableSelection } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import { clampRangeTo } from '../../../../../../src/shared/native-chat/input/quotes/selection-edge-walker'

// Read only when the selection changes, not per render: the text depends on layout, and the tab's
// own mount can squeeze the transcript to zero height, which blanks it and unmounts the tab again.
let quote: string | null = null
let subscriberCount = 0

function subscribe(onChange: () => void): () => void {
  const update = () => {
    quote = readQuote()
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

const readQuote = (): string | null => readNativeChatQuotableSelection(document.body)?.text ?? null

/** The agent-reply passage the page's selection holds, as desktop's Add to chat reads it; null otherwise. */
export function useMobileNativeChatSelectionQuote(): string | null {
  return useSyncExternalStore(subscribe, () => quote)
}

/** What is selected inside `body`'s plain text. It reads only that text: a dragged handle fires this
 *  constantly, and the quotable reader above scans the whole page. */
export function useMobileNativeChatSelectedTextIn(body: RefObject<unknown>): string | null {
  return useSyncExternalStore(subscribeToSelection, () => selectedTextIn(body.current))
}

function subscribeToSelection(onChange: () => void): () => void {
  document.addEventListener('selectionchange', onChange)
  return () => document.removeEventListener('selectionchange', onChange)
}

function selectedTextIn(body: unknown): string | null {
  const selection = document.getSelection()
  if (!(body instanceof Element) || !selection || selection.rangeCount === 0) {
    return null
  }
  const range = selection.getRangeAt(0)
  // Handles can run past the text; only what is inside it was meant.
  return range.intersectsNode(body) ? clampRangeTo(range, body).toString().trim() || null : null
}
