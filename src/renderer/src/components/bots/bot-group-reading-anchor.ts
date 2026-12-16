import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import {
  captureReadingLine,
  readingLineScrollTop,
  type ReadingLine
} from '../native-chat/viewport/find/native-chat-reading-line'

export type BotGroupReadingAnchor =
  | { atEnd: true }
  | { atEnd: false; messageId: string; offsetInRow: number; line?: ReadingLine }

export function captureBotGroupReadingAnchor(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  element: HTMLDivElement | null,
  followingEnd: boolean
): BotGroupReadingAnchor {
  if (!element || followingEnd) {
    return { atEnd: true }
  }
  const top = virtualizer.scrollOffset ?? element.scrollTop
  const row = virtualizer.getVirtualItemForOffset(top)
  if (!row || typeof row.key !== 'string') {
    return { atEnd: true }
  }
  return {
    atEnd: false,
    messageId: row.key,
    offsetInRow: top - row.start,
    line: captureReadingLine(element)
  }
}

export function botGroupReadingOffset(
  position: Extract<BotGroupReadingAnchor, { atEnd: false }>,
  element: HTMLElement,
  post: Element | undefined,
  row: VirtualItem,
  margin: number
): number {
  const line =
    position.line && post instanceof HTMLElement
      ? readingLineScrollTop(position.line, element, post)
      : undefined
  if (line !== undefined) {
    return line
  }
  // A complete reply may replace a shorter summary before the virtualizer measures it.
  const start = post instanceof HTMLElement ? margin + post.offsetTop : row.start
  const height = post instanceof HTMLElement ? post.offsetHeight : row.size
  return start + (position.offsetInRow < height ? position.offsetInRow : 0)
}
