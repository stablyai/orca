import type { RefObject } from 'react'

// Native screens draw no DOM selection; only the page offers a quote.
export function useMobileNativeChatSelectionQuote(): string | null {
  return null
}

export function useMobileNativeChatHasSelectionIn(_body: RefObject<unknown>): boolean {
  return false
}

export function readMobileNativeChatSelectionIn(_body: unknown): string {
  return ''
}
