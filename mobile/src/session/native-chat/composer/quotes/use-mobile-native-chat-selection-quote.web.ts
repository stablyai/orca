import { useSyncExternalStore, type RefObject } from 'react'
import {
  nativeChatRangeText,
  readNativeChatQuotableSelection
} from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import type { MobileNativeChatSelectionQuote } from './use-mobile-native-chat-selection-quote'

// Read only when the selection changes, not per render: the text depends on layout, and the tab's
// own mount can squeeze the transcript to zero height, which blanks it and unmounts the tab again.
let quote: MobileNativeChatSelectionQuote | null = null
let subscriberCount = 0

function subscribe(onChange: () => void): () => void {
  const update = () => {
    const next = readQuote()
    // The same passage keeps its snapshot, so a nudged handle redraws nothing.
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
  return (
    selected && {
      text: selected.text,
      replyId: selected.source.getAttribute('data-native-chat-reply-id')
    }
  )
}

/** The agent-reply passage the page's selection holds, as desktop's Add to chat reads it; null otherwise. */
export function useMobileNativeChatSelectionQuote(): MobileNativeChatSelectionQuote | null {
  return useSyncExternalStore(subscribe, () => quote)
}

/** Once a passage is acted on, its handles and the selection bar go. */
export function clearMobileNativeChatSelection(): void {
  document.getSelection()?.removeAllRanges()
}

/** A chat that leaves the page takes its selected passage along without a selectionchange. */
export function dropMobileNativeChatSelectionQuote(): void {
  if (quote !== null) {
    clearMobileNativeChatSelection()
  }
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
