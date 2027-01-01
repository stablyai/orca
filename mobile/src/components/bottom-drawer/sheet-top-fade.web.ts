import { type RefObject, useEffect } from 'react'
import { spacing } from '../../theme/mobile-theme'
import { scrollableNode } from './sheet-content-pull-down.web'

/** Fades a sheet's rows under their top once scrolled. A mask, as a glass sheet has no colour to fade into. */
export function SheetTopFade(props: { list: RefObject<unknown>; enabled?: boolean }): null {
  const { list, enabled = true } = props
  useEffect(() => {
    const node = enabled ? scrollableNode(list.current) : null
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
      const mask = fade > 0 ? `linear-gradient(transparent, #000 ${fade}px)` : ''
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
  }, [enabled, list])
  return null
}
