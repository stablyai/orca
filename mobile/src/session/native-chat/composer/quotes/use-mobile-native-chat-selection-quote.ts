export type MobileNativeChatSelectionQuote = { text: string; replyId: string | undefined }

// Native screens draw no DOM selection; only the page offers a quote.
export function useMobileNativeChatSelectionQuote(): MobileNativeChatSelectionQuote | null {
  return null
}

export function clearMobileNativeChatSelection(): void {}
