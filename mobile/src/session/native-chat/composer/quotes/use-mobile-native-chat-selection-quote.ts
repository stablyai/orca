import type { RefObject } from 'react'
import type { TextSelectionRange } from '../../transcript/message-actions/mobile-native-chat-message-quote'

// Native screens draw no DOM selection; only the page offers a quote.
export function useMobileNativeChatSelectionQuote(): string | null {
  return null
}

export function useMobileNativeChatSelectedTextIn(_body: RefObject<unknown>): string | null {
  return null
}

export function useMobileNativeChatInitialTextSelection(
  _body: RefObject<unknown>,
  _range: TextSelectionRange | null
): void {}
