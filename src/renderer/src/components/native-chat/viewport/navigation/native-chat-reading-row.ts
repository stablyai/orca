import { useEffect } from 'react'
import { nativeChatRowDrawnAbove } from '../virtualization/use-native-chat-viewport-align'
import type { NativeChatReadingPosition } from './native-chat-reading-position-entry'

/**
 * The first row reaching below the viewport's top, by its message, and how far the reader is into it: a transcript
 * row, or a waiting message drawn after them. A reader past every row is held by the last one, further in.
 */
export function readingPositionOf(
  container: HTMLElement,
  messageIdAt: (index: number) => string | null,
  waitingMessageIdAt: (index: number) => string | null
): NativeChatReadingPosition | null {
  const top = container.getBoundingClientRect().top
  let anchor: HTMLElement | null = null
  // Only the transcript's own rows: tool runs index their members with `data-index` too.
  for (const row of container.querySelectorAll<HTMLElement>(
    '[data-native-chat-window] > [data-index], [data-native-chat-waiting-index]'
  )) {
    anchor = row
    if (row.getBoundingClientRect().bottom > top) {
      break
    }
  }
  if (!anchor) {
    return null
  }
  const { index, nativeChatWaitingIndex } = anchor.dataset
  const messageId =
    index === undefined
      ? waitingMessageIdAt(Number.parseInt(nativeChatWaitingIndex ?? '', 10))
      : messageIdAt(Number.parseInt(index, 10))
  // Measured from where the row draws, as a landing aligns it: a continuing row draws above its own top.
  const drawnTop = anchor.getBoundingClientRect().top - nativeChatRowDrawnAbove(anchor)
  return messageId ? { messageId, offset: Math.max(0, top - drawnTop) } : null
}

/** A detached reading position from scroll events; `stale` once the reader scrolls again, until a frame captures it. */
export type NativeChatDetachedPosition = {
  tabId: string
  key: string
  position: NativeChatReadingPosition | null
  stale?: true
  /** A frame since the reader's first scroll found them away from the newest rows. */
  away?: true
}

/** Captures where the reader is on each scrolled frame, for the chat tab and transcript shown, while `tabId` is set. */
export function useNativeChatDetachedPosition(
  cachedRef: React.RefObject<NativeChatDetachedPosition | null>,
  scrollRef: React.RefObject<HTMLDivElement | null>,
  tabId: string | undefined,
  key: string,
  latest: React.RefObject<{
    readerAtEnd: () => boolean
    messageIdAt: (index: number) => string | null
    waitingMessageIdAt: (index: number) => string | null
  }>
): void {
  useEffect(() => {
    const container = scrollRef.current
    if (tabId === undefined || !container) {
      return
    }
    let frame = 0
    const capture = (): void => {
      frame = 0
      const position = !latest.current.readerAtEnd()
        ? readingPositionOf(
            container,
            latest.current.messageIdAt,
            latest.current.waitingMessageIdAt
          )
        : null
      const previous = cachedRef.current
      const wasAway = previous?.tabId === tabId && previous.key === key && previous.away === true
      cachedRef.current =
        wasAway || position !== null
          ? { tabId, key, position, away: true }
          : { tabId, key, position }
    }
    const onScroll = (): void => {
      if (frame === 0) {
        frame = requestAnimationFrame(capture)
      }
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [cachedRef, scrollRef, tabId, key, latest])
}
