import { useSyncExternalStore, type RefObject } from 'react'
import {
  nativeChatRangeText,
  readNativeChatQuotableSelection
} from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'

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

/** Whether anything inside `body` is selected: only that, since a dragged handle fires this constantly. */
export function useMobileNativeChatHasSelectionIn(body: RefObject<unknown>): boolean {
  return useSyncExternalStore(subscribeToSelection, () => selectedRangeIn(body.current) !== null)
}

/** What is selected inside `body`, as a quote of a drawn reply reads. */
export function readMobileNativeChatSelectionIn(body: unknown): string {
  const range = selectedRangeIn(body)
  return range && body instanceof Element ? nativeChatRangeText(range, body) : ''
}

function subscribeToSelection(onChange: () => void): () => void {
  document.addEventListener('selectionchange', onChange)
  return () => document.removeEventListener('selectionchange', onChange)
}

function selectedRangeIn(body: unknown): Range | null {
  const selection = document.getSelection()
  if (!(body instanceof Element) || !selection || selection.rangeCount === 0) {
    return null
  }
  const range = selection.getRangeAt(0)
  return !range.collapsed && range.intersectsNode(body) ? range : null
}
