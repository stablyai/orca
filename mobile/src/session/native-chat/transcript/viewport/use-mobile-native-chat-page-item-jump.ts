import { useLayoutEffect } from 'react'
import { spacing } from '../../../../theme/mobile-theme'
import {
  mobileNativeChatRowId,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import type { MobileNativeChatItemJump } from './use-mobile-native-chat-item-navigation'

// A long reply can span many screens. Markdown may split or omit the source text,
// in which case the row and the search preview still identify the result.
function matchBox(node: HTMLElement, match: string) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const offset = text.nodeValue?.indexOf(match) ?? -1
    if (offset >= 0) {
      const range = document.createRange()
      range.setStart(text, offset)
      range.setEnd(text, offset + match.length)
      const box = range.getBoundingClientRect()
      if (box.height > 0) {
        return box
      }
    }
  }
  return null
}

export function useMobileNativeChatPageItemJump({
  itemJump,
  scroller,
  forgetPlace,
  first,
  keepDrawn,
  write
}: {
  itemJump?: MobileNativeChatItemJump
  scroller: () => MobileNativeChatScrollNode | null
  forgetPlace: () => void
  first: number
  keepDrawn: (first: number) => void
  write: (node: MobileNativeChatScrollNode, offset: number) => void
}) {
  useLayoutEffect(() => {
    const s = scroller()
    if (!s || !itemJump) {
      return
    }
    const node = Array.from(s.querySelectorAll('[data-testid^="chat-row:"]')).find(
      (node) => node.getAttribute('data-testid') === mobileNativeChatRowId(itemJump.rowKey)
    )
    if (!node) {
      return
    }
    const match =
      itemJump.match && node instanceof HTMLElement ? matchBox(node, itemJump.match) : null
    const box = match ?? node.getBoundingClientRect()
    const view = s.getBoundingClientRect()
    if (box.bottom <= box.top) {
      return
    }
    forgetPlace()
    if (box.top < view.top + spacing.lg || box.bottom > view.bottom) {
      itemJump.beforeScroll()
      write(s, s.scrollTop + box.top - view.top - spacing.lg)
    }
    keepDrawn(first)
    itemJump.complete()
  }, [first, itemJump, keepDrawn, forgetPlace, scroller, write])
}
