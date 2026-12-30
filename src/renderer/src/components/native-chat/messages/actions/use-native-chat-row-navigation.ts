import { useCallback, type RefObject } from 'react'

export function useNativeChatRowNavigation(
  rowRef: RefObject<HTMLDivElement | null>,
  onScrollMessageToTop: (element: HTMLElement) => void
): () => void {
  // Folding from a prompt's bottom can leave the reader past its new end.
  return useCallback(() => {
    const row = rowRef.current
    const viewport = row?.closest('[data-native-chat-scroll]')
    if (row && viewport && row.getBoundingClientRect().top < viewport.getBoundingClientRect().top) {
      onScrollMessageToTop(row)
    }
  }, [onScrollMessageToTop, rowRef])
}
