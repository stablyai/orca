import { glideScroll } from '../../components/motion/scroll-ease.web'
import { statusBarTapScroller } from './status-bar-tap-scrollers'

/** The iOS app calls this when its status bar is tapped; WebKit never tells the page itself. */
const STATUS_BAR_TAP = '__orcaStatusBarTap'
const READER_INPUT = ['touchstart', 'wheel', 'pointerdown'] as const
// Where to look for the screen's scroller; what covers a point (a sheet, a menu) wins it.
const PROBE_X = [0.5, 0.25, 0.75]
const PROBE_Y = [0.5, 0.3, 0.7]

/**
 * `back` is how far down the reader was, and `mark` what they were looking at there, which still finds
 * the place after older rows load above it. A trip whose way back was taken is over once it lands.
 */
type Trip = {
  back: number
  mark: Mark | null
  heading: 'top' | 'back'
  stopGlide: (() => void) | null
}
type Mark = { element: Element; top: number }
const trips = new WeakMap<HTMLElement, Trip>()

const scrollsVertically = (node: HTMLElement): boolean =>
  node.scrollHeight > node.clientHeight + 1 &&
  /^(auto|scroll)$/.test(getComputedStyle(node).overflowY)

function mainScroller(): HTMLElement | null {
  let main: HTMLElement | null = null
  let area = 0
  for (const x of PROBE_X) {
    for (const y of PROBE_Y) {
      let node = document.elementFromPoint(window.innerWidth * x, window.innerHeight * y)
      for (; node; node = node.parentElement) {
        const size = node.clientWidth * node.clientHeight
        if (node instanceof HTMLElement && size > area && scrollsVertically(node)) {
          main = node
          area = size
        }
      }
    }
  }
  return main
}

function markIn(node: HTMLElement): Mark | null {
  const view = node.getBoundingClientRect()
  const element = document.elementFromPoint(view.left + view.width / 2, view.top + view.height / 2)
  return element && element !== node && node.contains(element)
    ? { element, top: element.getBoundingClientRect().top - view.top }
    : null
}

function wayBack(node: HTMLElement, { back, mark }: Trip): number {
  const place =
    mark && node.contains(mark.element)
      ? node.scrollTop +
        mark.element.getBoundingClientRect().top -
        node.getBoundingClientRect().top -
        mark.top
      : back
  return Math.max(0, Math.min(place, node.scrollHeight - node.clientHeight))
}

function glide(node: HTMLElement, trip: Trip): void {
  trip.stopGlide?.()
  let cancel = (): void => {}
  const stop = (): void => {
    cancel()
    trip.stopGlide = null
    READER_INPUT.forEach((type) => node.removeEventListener(type, stop))
  }
  trip.stopGlide = stop
  READER_INPUT.forEach((type) => node.addEventListener(type, stop, { passive: true }))
  const target = trip.heading === 'top' ? 0 : wayBack(node, trip)
  cancel = glideScroll({
    distance: target - node.scrollTop,
    viewHeight: node.clientHeight,
    place: (left) => {
      statusBarTapScroller(node)?.scrolling?.()
      node.scrollTop = target - left
    },
    done: stop
  })
}

function tapScroller(node: HTMLElement): void {
  const above = node.scrollTop
  const known = trips.get(node)
  const gliding = known?.stopGlide != null
  if (known?.heading === 'top' && (above <= 1 || gliding)) {
    known.heading = 'back'
    glide(node, known)
    return
  }
  if (above <= 1) {
    return
  }
  // Less than a screen from the top still counts as there, so the place left before it is kept.
  const kept = known && (gliding || (known.heading === 'top' && above <= node.clientHeight))
  const trip: Trip = kept
    ? known
    : { back: above, mark: markIn(node), heading: 'top', stopGlide: null }
  trip.heading = 'top'
  trips.set(node, trip)
  glide(node, trip)
}

/** iOS scrolls a native list to its top on this tap; the page does the same, and a second tap goes back. */
export function startAnsweringStatusBarTaps(): void {
  Reflect.set(globalThis, STATUS_BAR_TAP, () => {
    const node = mainScroller()
    if (!node) {
      return
    }
    const tapped = statusBarTapScroller(node)?.tapped
    if (tapped) {
      tapped()
    } else {
      tapScroller(node)
    }
  })
}
