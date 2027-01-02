import { type RefObject, useLayoutEffect } from 'react'
import { spacing } from '../../theme/mobile-theme'
import { SHEET_BAR } from '../nav-bar/sheet-bar-mark'
import { scrollableNode } from './sheet-content-pull-down.web'

/** Fades a sheet's content out under its top once scrolled. A mask, as a glass sheet has no colour to fade into. */
export function useSheetTopFade(scrollRef: RefObject<unknown>, enabled: boolean): void {
  // Before the first paint: a picker opens part-way down its list.
  useLayoutEffect(() => {
    const node = enabled ? scrollableNode(scrollRef.current) : null
    if (node === null) {
      return undefined
    }
    let drawn = 0
    const draw = () => {
      const fade = Math.min(Math.max(node.scrollTop, 0), spacing.xl)
      if (fade === drawn) {
        return
      }
      drawn = fade
      // A bar that stays at the top draws the fade under itself.
      const mask =
        fade > 0 && !node.querySelector(`[data-${SHEET_BAR}]`)
          ? `linear-gradient(transparent, #000 ${fade}px)`
          : ''
      node.style.setProperty('mask-image', mask)
      node.style.setProperty('-webkit-mask-image', mask)
    }
    draw()
    node.addEventListener('scroll', draw, { passive: true })
    return () => {
      node.removeEventListener('scroll', draw)
      node.style.removeProperty('mask-image')
      node.style.removeProperty('-webkit-mask-image')
    }
  }, [enabled, scrollRef])
}

/** For a sheet that scrolls a list of its own. Goes after the list, as SearchScroll does. */
export function SheetTopFade({ list }: { list: RefObject<unknown> }): null {
  useSheetTopFade(list, true)
  return null
}
