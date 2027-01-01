import { useLayoutEffect } from 'react'
import { spacing } from '../../../../theme/mobile-theme'
import {
  mobileNativeChatRowId,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import type { MobileNativeChatItemJump } from './use-mobile-native-chat-item-navigation'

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
    const box = node.getBoundingClientRect()
    const view = s.getBoundingClientRect()
    if (box.bottom <= box.top) {
      return
    }
    forgetPlace()
    // Where the header or the composer covers the list, a row counts as seen only clear of both.
    const style = s instanceof HTMLElement ? getComputedStyle(s) : null
    const top = view.top + (Number.parseFloat(style?.scrollPaddingTop ?? '') || 0) + spacing.lg
    const bottom = view.bottom - (Number.parseFloat(style?.paddingBottom ?? '') || 0)
    if (box.top < top || box.bottom > bottom) {
      itemJump.beforeScroll()
      write(s, s.scrollTop + box.top - top)
    }
    keepDrawn(first)
    itemJump.complete()
  }, [first, itemJump, keepDrawn, forgetPlace, scroller, write])
}
