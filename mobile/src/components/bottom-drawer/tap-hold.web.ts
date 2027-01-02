import { createContext } from 'react'
import { SEE_THROUGH } from '../../platform/sight.web'
import { SECOND_TAP_MS } from '../motion/sheet-motion-values'

/** Covers the page itself: a closing sheet no longer blocks what is under it, and a row's hidden
 *  swipe buttons take touches even inside a parent with pointerEvents "none". */
function holdPageTaps(): void {
  const cover = document.createElement('div')
  cover.setAttribute(SEE_THROUGH, '')
  cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647'
  // A tap that lifts once the cover is gone would click what is under it; this also keeps text focus.
  const swallow = (event: Event) => event.preventDefault()
  cover.addEventListener('touchstart', swallow, { passive: false })
  cover.addEventListener('mousedown', swallow)
  document.body.append(cover)
  setTimeout(() => cover.remove(), SECOND_TAP_MS)
}

export const HoldTapsContext = createContext(holdPageTaps)

const PAGE_HOLD = { held: false, hold: holdPageTaps, afterHold: (run: () => void) => run() }

export function useTapHold(): typeof PAGE_HOLD {
  return PAGE_HOLD
}
