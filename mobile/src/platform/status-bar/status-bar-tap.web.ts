import { glideScroll } from '../../components/motion/scroll-ease.web'
import { lineOnScreen } from './line-on-screen'
import { statusBarTapScroller } from './status-bar-tap-scrollers'

/** The iOS app calls this when its status bar is tapped; WebKit never tells the page itself. */
const STATUS_BAR_TAP = '__orcaStatusBarTap'
const READER_INPUT = ['touchstart', 'wheel', 'pointerdown'] as const
// Where to look for the screen's scroller; what covers a point (a sheet, a menu) wins it.
const PROBE_X = [0.5, 0.25, 0.75]
const PROBE_Y = [0.5, 0.3, 0.7]

/**
 * `back` is how far down the reader was, and `mark` what they were looking at there, which still finds
 * the place after rows load above it. A trip lasts until the reader is back or scrolls off elsewhere.
 */
type Trip = {
  back: number
  mark: ReturnType<typeof lineOnScreen>
  heading: 'top' | 'back'
  stopGlide: (() => void) | null
  /** Where the last glide left the reader. */
  restedAt: number
  end: () => void
}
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
    trip.restedAt = node.scrollTop
    READER_INPUT.forEach((type) => node.removeEventListener(type, stop))
  }
  trip.stopGlide = stop
  READER_INPUT.forEach((type) => node.addEventListener(type, stop, { passive: true }))
  const target = (): number => (trip.heading === 'top' ? 0 : wayBack(node, trip))
  cancel = glideScroll({
    distance: target() - node.scrollTop,
    viewHeight: node.clientHeight,
    place: (left) => {
      statusBarTapScroller(node)?.scrolling?.()
      node.scrollTop = target() - left
    },
    done: () => {
      stop()
      if (trip.heading === 'back') {
        trip.end()
      }
    }
  })
}

function startTrip(node: HTMLElement): Trip {
  const trip: Trip = {
    back: node.scrollTop,
    mark: lineOnScreen(node),
    heading: 'top',
    stopGlide: null,
    restedAt: node.scrollTop,
    end: () => {
      node.removeEventListener('scroll', scrolled)
      trips.delete(node)
    }
  }
  // More than a screen from where the trip left them, the reader is reading somewhere new.
  function scrolled(): void {
    if (!trip.stopGlide && Math.abs(node.scrollTop - trip.restedAt) > node.clientHeight) {
      trip.end()
    }
  }
  node.addEventListener('scroll', scrolled, { passive: true })
  trips.set(node, trip)
  return trip
}

function tapScroller(node: HTMLElement): void {
  const known = trips.get(node)
  if (known) {
    known.heading = known.heading === 'top' ? 'back' : 'top'
    glide(node, known)
  } else if (node.scrollTop > 1) {
    glide(node, startTrip(node))
  }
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
