import { createContext } from 'react'
import { SECOND_TAP_MS } from '../motion/sheet-motion-values'

/** Covers the page itself: a closing sheet no longer blocks what is under it, and a row's hidden
 *  swipe buttons take touches even inside a parent with pointerEvents "none". */
function holdPageTaps(): void {
  const cover = document.createElement('div')
  cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647'
  document.body.append(cover)
  setTimeout(() => cover.remove(), SECOND_TAP_MS)
}

export const HoldTapsContext = createContext(holdPageTaps)

export function useTapHold(): [held: boolean, hold: () => void] {
  return [false, holdPageTaps]
}
