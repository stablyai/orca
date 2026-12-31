import { type RefObject, useLayoutEffect } from 'react'
import type { ScrollViewInstance } from 'react-native'
import { spacing } from '../../theme/mobile-theme'
import { SHEET_BAR } from '../nav-bar/sheet-bar-mark'
import { scrollableNode } from './sheet-content-pull-down.web'

const FADE_PX = spacing.xl

/** Fades a sheet's content out where more of it is past an edge. A mask, as a glass sheet has no colour to fade into. */
export function useSheetEdgeFade(
  scrollRef: RefObject<ScrollViewInstance | null>,
  enabled: boolean
): void {
  // Before the first paint: a picker opens part-way down its list.
  useLayoutEffect(() => {
    const node = enabled ? scrollableNode(scrollRef.current) : null
    if (node === null) {
      return undefined
    }
    const draw = () => {
      const { scrollTop, scrollHeight, clientHeight } = node
      // A bar that stays at the top draws the fade under itself.
      const above = scrollTop > 0 && !node.querySelector(`[data-${SHEET_BAR}]`) ? scrollTop : 0
      const top = Math.min(above, FADE_PX)
      const bottom = Math.min(Math.max(scrollHeight - clientHeight - scrollTop, 0), FADE_PX)
      const mask =
        top > 0 || bottom > 0
          ? `linear-gradient(transparent, #000 ${top}px calc(100% - ${bottom}px), transparent)`
          : ''
      node.style.setProperty('mask-image', mask)
      node.style.setProperty('-webkit-mask-image', mask)
    }
    draw()
    const resized = new ResizeObserver(draw)
    resized.observe(node)
    if (node.firstElementChild) {
      resized.observe(node.firstElementChild)
    }
    node.addEventListener('scroll', draw, { passive: true })
    return () => {
      resized.disconnect()
      node.removeEventListener('scroll', draw)
      node.style.removeProperty('mask-image')
      node.style.removeProperty('-webkit-mask-image')
    }
  }, [enabled, scrollRef])
}
