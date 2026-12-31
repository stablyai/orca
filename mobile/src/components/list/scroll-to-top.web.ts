import type { scrollListToTop as nativeScrollListToTop } from './scroll-to-top'
import { glideScroll } from '../motion/scroll-ease.web'

const READER_INPUT = ['touchstart', 'wheel'] as const

/** For a second tap on the open tab. The reader's next touch stops it, and so does another scroll. */
export const scrollListToTop: typeof nativeScrollListToTop = (list) => {
  const node: unknown = list?.getScrollResponder()?.getNativeScrollRef()
  if (!(node instanceof HTMLElement) || node.scrollTop < 1) {
    return
  }
  let cancel = (): void => {}
  const stop = (): void => {
    cancel()
    READER_INPUT.forEach((type) => node.removeEventListener(type, stop))
  }
  READER_INPUT.forEach((type) => node.addEventListener(type, stop, { passive: true }))
  let last = node.scrollTop
  cancel = glideScroll({
    distance: -node.scrollTop,
    viewHeight: node.clientHeight,
    place: (left) => {
      // Moved by something else, such as another tab opening at its own place.
      if (Math.abs(node.scrollTop - last) <= 1) {
        node.scrollTop = -left
        last = node.scrollTop
      }
    },
    done: stop
  })
}
