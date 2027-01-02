import { useEffect, useEffectEvent, type RefObject } from 'react'
import type { ScrollGeometry } from './native-chat-autoscroll'

/** Focus can move the reader in the same frame as a resize, before a classified scroll event. */
export function useNativeChatFocusScroll(
  scrollRef: RefObject<HTMLElement | null>,
  previousGeometryRef: RefObject<ScrollGeometry | null>,
  onFocusScroll: () => void
): void {
  const readerMoves = useEffectEvent(onFocusScroll)
  useEffect(() => {
    const container = scrollRef.current
    if (!container) {
      return
    }
    const focus = (event: FocusEvent): void => {
      if (!(event.target instanceof HTMLElement) || event.target === container) {
        return
      }
      const bounds = event.target.getBoundingClientRect()
      const view = container.getBoundingClientRect()
      const previous = previousGeometryRef.current
      if (
        bounds.top < view.top ||
        bounds.bottom > view.bottom ||
        (previous !== null && previous.scrollTop !== container.scrollTop)
      ) {
        readerMoves()
      }
    }
    container.addEventListener('focusin', focus)
    return () => container.removeEventListener('focusin', focus)
  }, [scrollRef, previousGeometryRef])
}
