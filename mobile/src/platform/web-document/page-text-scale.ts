import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import { pageTextZoom } from './frame-text-zoom'

// Bars and menus hold up to here; iOS accessibility sizes go to 3.6.
export const MAX_PAGE_TEXT_SCALE = 1.6

let scale = 1
const listeners = createListenerSet()

export const subscribePageTextScale = listeners.subscribe

export function getPageTextScale(): number {
  return scale
}

/** Sizes all of the page's text. A phone whose WebView zooms text by itself sends 1. */
export function applyPageTextScale(sent: number): void {
  const applied = Math.min(sent, MAX_PAGE_TEXT_SCALE)
  document.documentElement.style.setProperty('-webkit-text-size-adjust', `${applied * 100}%`)
  scale = applied === 1 ? pageTextZoom(document) : applied
  listeners.notify()
}
