import type { RefObject } from 'react'

// Native screens draw no DOM selection; only the page offers a quote.
export function useMobileNativeChatSelectionQuote(): string | null {
  return null
}

export function useMobileNativeChatSelectedTextIn(_body: RefObject<unknown>): string | null {
  return null
}
