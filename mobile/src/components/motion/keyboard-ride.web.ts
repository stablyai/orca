import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { HostInstance, ViewStyle } from 'react-native'
import {
  isInteractiveKeyboardDragActive,
  LIVE_KEYBOARD_INSET_CSS_VAR,
  LIVE_KEYBOARD_TRANSITION_CSS_VAR,
  startKeyboardRide,
  subscribeInteractiveKeyboardDragSettled,
  takeDraggedKeyboardInset
} from '../../mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import { keyboardMotion } from '../../platform/keyboard/keyboard-occlusion'
import { KEYBOARD_CURVE } from './keyboard-follow'
import type { KeyboardRideRest } from './keyboard-ride'
import { KEYBOARD_RIDE_FIT, KEYBOARD_RIDE_LAID } from './keyboard-ride-laid'
import { roomAround } from './room-around'
import { cubicBezierCss } from './sheet-motion-values'

const EASING = cubicBezierCss(KEYBOARD_CURVE)

// A finger dragging the keyboard sets its live height from the window's bottom, for the column it lifted.
const paddingBottom = (pad: number, floor: number, below: number, lifted = pad > floor): string =>
  lifted
    ? `max(calc(var(${LIVE_KEYBOARD_INSET_CSS_VAR}, ${pad + below}px) - ${below}px), ${floor}px)`
    : `${pad}px`

const translatedY = (element: Element): number =>
  new DOMMatrixReadOnly(getComputedStyle(element).transform).m42

/** The column's first child, what scrolls in it (or all of it), and the first thing drawn there. */
function readingPartsOf(column: HTMLElement) {
  const child = column.firstElementChild
  const body = child instanceof HTMLElement ? child : column
  // A fading copy of what just left the chat comes first and is gone in a moment.
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT, (node) =>
    node instanceof Element && node.getAttribute('aria-hidden') === 'true'
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT
  )
  let scroller: HTMLElement | null = null
  for (let node: Node | null = body; node !== null; node = walker.nextNode()) {
    if (!(node instanceof HTMLElement)) {
      continue
    }
    if (scroller === null && /auto|scroll/.test(getComputedStyle(node).overflowY)) {
      scroller = node
    } else if (node.firstElementChild === null && node.offsetHeight > 0) {
      return { body, scroller: scroller ?? body, first: node }
    }
  }
  return { body, scroller: scroller ?? body, first: null }
}

/**
 * Moves a column (its box, and the transcript above it) with the keyboard as one compositor
 * transform and one layout: laid out over the keyboard once it is up, and at the bottom before it
 * leaves, so whatever the slide uncovers is already drawn.
 */
function createKeyboardRide(
  column: HTMLElement,
  { pad, floor, below, isFollowing }: KeyboardRideRest & { below: number }
) {
  let target = { pad, floor, below }
  /** The padding laid out now. */
  let laid = pad
  let lifted = pad > floor
  let body = column
  let scroller = column
  let following = true
  let first: Element | null = null
  let motions: Animation[] = []
  let riding: ReturnType<typeof keyboardMotion> | undefined
  let release: (() => void) | null = null
  let resizes: ResizeObserver | null = null
  /** What `wayLeft` said as the ride set off, and last. */
  let aimed = 0
  let way = 0
  let watching: number | null = null
  /** How far the list is drawn past its own edge, for what comes up from under it. */
  let past = 0

  const announce = () => scroller.dispatchEvent(new Event(KEYBOARD_RIDE_LAID, { bubbles: true }))
  const writePadding = () => {
    // Until a finger is done taking the keyboard away, the column follows it down.
    lifted = laid > target.floor || (lifted && isInteractiveKeyboardDragActive())
    column.style.paddingBottom = paddingBottom(laid, target.floor, target.below, lifted)
  }
  const lay = (next: number) => {
    const scrolledTo = scroller.scrollTop + next - laid
    const resized = next !== laid
    laid = next
    writePadding()
    // A list that keeps its own place does so when told, below.
    if (following && resized && !isFollowing) {
      scroller.scrollTop = scrolledTo
    }
    announce()
  }
  const drawPast = (px: number) => {
    if (px !== past) {
      past = px
      scroller.style.marginBottom = px > 0 ? `${-px}px` : ''
    }
  }
  const stop = () => {
    motions.forEach((motion) => motion.cancel())
    motions = []
    resizes?.disconnect()
    resizes = null
    if (watching !== null) {
      cancelAnimationFrame(watching)
      watching = null
    }
    body.style.overflow = scroller.style.top = ''
    drawPast(0)
  }
  const settle = () => {
    stop()
    release?.()
    release = null
  }
  const land = () => {
    lay(target.pad)
    // Again once React has drawn what the first one changed, such as a card's height.
    queueMicrotask(announce)
    settle()
  }
  const slide = (
    element: HTMLElement,
    from: number,
    to: number,
    { duration, startTime }: { duration: number; startTime: number | null },
    also?: KeyframeEffectOptions
  ) => {
    const motion = element.animate(
      [{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }],
      { duration, easing: EASING, fill: 'both', ...also }
    )
    motion.onfinish = () => {
      followLate()
      // The last of several to end lands them; by the next one's turn there are none.
      if (motions.includes(motion) && motions.every((each) => each.playState === 'finished')) {
        flushSync(land)
      }
    }
    if (startTime !== null) {
      // The keys are on their way, so whatever this took to get drawn is skipped, not added.
      motion.startTime = startTime
    }
    motions.push(motion)
    return motion
  }
  /** The column's own points in what is drawn: the tabs sidebar scales the page as it opens. */
  const scale = () => column.getBoundingClientRect().height / column.offsetHeight
  const transcriptTop = () => (first?.getBoundingClientRect().top ?? 0) / scale()
  /** Where it is laid out, wherever the ride has it now. */
  const laidTop = () => (first ? roomAround(first, scroller).above / scale() : 0)
  /** How far it still goes once laid out over the keyboard: empty room under it gives way first. */
  const wayLeft = (): number => {
    if (!following || laid === target.pad) {
      return 0
    }
    const now = laidTop()
    const { scrollTop } = scroller
    const { paddingBottom: padding } = column.style
    const wasPast = past
    const tryOut = (bottom: string, scrollTo: number) => {
      column.style.paddingBottom = bottom
      if (!isFollowing) {
        scroller.scrollTop = scrollTo
      }
      scroller.dispatchEvent(new Event(KEYBOARD_RIDE_FIT, { bubbles: true }))
    }
    drawPast(0)
    tryOut(paddingBottom(target.pad, target.floor, target.below), scrollTop + target.pad - laid)
    const end = laidTop()
    tryOut(padding, scrollTop)
    drawPast(wasPast)
    if (scroller.scrollTop !== scrollTop) {
      scroller.scrollTop = scrollTop
    }
    return end - now
  }
  /** The box can grow on the way, as it does when tapped, and use up room the ride had counted on. */
  const aimAgain = () => {
    first = readingPartsOf(column).first
    way = wayLeft()
    scroller.style.top = `${way - aimed}px`
  }
  /** A sent message kept its place, and the turn it waited for ended on the way. */
  const followLate = () => {
    if (following || !isFollowing?.()) {
      return
    }
    following = true
    const before = way
    aimAgain()
    if (way !== before) {
      const timing = { duration: riding?.ms ?? 0, startTime: null }
      slide(scroller, before - way, 0, timing, { fill: 'none', composite: 'add' })
    }
  }
  const watch = () => {
    followLate()
    watching = requestAnimationFrame(watch)
  }
  const to = (next: { pad: number; floor: number; below: number }) => {
    const dragged = takeDraggedKeyboardInset()
    if (next.pad === target.pad && next.floor === target.floor && next.below === target.below) {
      return
    }
    target = next
    riding = keyboardMotion(riding)
    const { ms: duration, passedMs } = riding
    const timing = { duration, startTime: passedMs > 0 ? performance.now() - passedMs : null }
    const shown =
      dragged === null ? laid - translatedY(column) : Math.max(dragged - next.below, next.floor)
    const parts = readingPartsOf(column)
    first = parts.first
    scroller = parts.scroller
    following =
      isFollowing?.() ?? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 2
    if (
      duration === 0 ||
      shown === next.pad ||
      isInteractiveKeyboardDragActive() ||
      column.offsetHeight === 0
    ) {
      land()
      return
    }
    const drawn = transcriptTop()
    stop()
    body = parts.body
    if (next.pad < laid) {
      lay(next.pad)
    }
    const from = laid - shown
    const lift = laid - next.pad
    way = aimed = wayLeft()
    const scrollerFrom = drawn - transcriptTop() - from
    const scrollerTo = way - lift
    if (Math.abs(scrollerFrom) >= 0.5 || Math.abs(scrollerTo) >= 0.5) {
      // A chat under glass runs on past its box, where this clip would cut it at the composer.
      const inside = scroller !== body && scroller.offsetHeight <= body.offsetHeight
      body.style.overflow = inside ? 'hidden' : ''
      // Only a list goes further than the keys, for a field that opened out of sight.
      drawPast(Math.max(0, Math.floor(-scrollerTo)))
      slide(scroller, scrollerFrom, scrollerTo, timing)
    }
    slide(column, from, lift, timing)
    release ??= startKeyboardRide(land)
    if (lift !== 0) {
      resizes = new ResizeObserver(aimAgain)
      resizes.observe(scroller)
      watching = requestAnimationFrame(watch)
    }
  }
  // A chat hidden with the keyboard up comes back with the padding it had then.
  const found = column.style.paddingBottom
  writePadding()
  if (column.style.paddingBottom !== found) {
    announce()
  }
  return { to, settle, dragSettled: writePadding }
}

/** The style of a column whose first child is a transcript and last its box; its parent clips it. */
export function useKeyboardRide(
  columnRef: RefObject<HostInstance | null>,
  { pad, floor, below = 0, isFollowing }: KeyboardRideRest
): ViewStyle {
  const ride = useRef<ReturnType<typeof createKeyboardRide> | null>(null)
  useLayoutEffect(() => {
    const column: unknown = columnRef.current
    if (column instanceof HTMLElement) {
      ride.current ??= createKeyboardRide(column, { pad, floor, below, isFollowing })
      ride.current.to({ pad, floor, below })
    }
  }, [columnRef, pad, floor, below, isFollowing])
  useLayoutEffect(() => {
    const offSettled = subscribeInteractiveKeyboardDragSettled(() => ride.current?.dragSettled())
    return () => {
      offSettled()
      ride.current?.settle()
      ride.current = null
    }
  }, [])
  // The ride writes the padding from here on, so React always names the first one.
  const [style] = useState(
    () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web forwards CSS var() and transition strings directly to inline styles.
      ({
        paddingBottom: paddingBottom(pad, floor, below),
        transitionProperty: 'padding-bottom',
        transitionDuration: `var(${LIVE_KEYBOARD_TRANSITION_CSS_VAR}, 0ms)`,
        transitionTimingFunction: EASING
      }) as unknown as ViewStyle
  )
  return style
}
