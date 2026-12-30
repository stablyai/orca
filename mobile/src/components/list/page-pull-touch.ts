import { triggerSnap } from '../../platform/haptics/haptics'
import { PULL_THRESHOLD as THRESHOLD, unband } from './page-pull-motion'

// One finger's pull: where it started, how far the list follows it, and when it may take over.

// The haptic re-arms only after the pull backs off this far, so a finger resting on the line stays quiet.
const REARM = 8

export type PullTouch = {
  y0: number
  x0: number
  claimed: boolean
  // The node the finger went down on keeps the touch's events even once it leaves the list.
  target: EventTarget | null
  base: number
  extent: number
  armed: boolean
  lastOffset: number
  lastTime: number
  velocity: number
  scrolled: boolean
}

export function isTouchEvent(event: Event): event is TouchEvent {
  return 'touches' in event
}

export function startTouch(event: TouchEvent): PullTouch {
  const point = event.touches[0]
  return {
    x0: point.clientX,
    y0: point.clientY,
    claimed: false,
    target: event.target,
    base: 0,
    extent: 0,
    armed: true,
    lastOffset: 0,
    lastTime: event.timeStamp,
    velocity: 0,
    scrolled: false
  }
}

// Anything but a downward drag at the very top is the browser's own scroll.
export function pullsDown(
  event: TouchEvent,
  dx: number,
  dy: number,
  scroller: HTMLElement,
  root: HTMLElement
): boolean {
  return (
    event.cancelable &&
    dy > Math.abs(dx) &&
    scroller.scrollTop < 1 &&
    !scrolledBetween(event.target, scroller, root)
  )
}

// The pull takes over from wherever the list is drawn now, a settle caught mid-way included.
export function begin(current: PullTouch, y: number, offset: number, extent: number): void {
  current.claimed = true
  current.y0 = y
  current.extent = extent
  current.base = unband(offset, extent)
  current.armed = offset < THRESHOLD
  current.lastOffset = offset
}

// The release speed, and the haptic once the pull crosses the line (not while a refresh holds).
export function track(current: PullTouch, offset: number, time: number, quiet: boolean): void {
  const elapsed = time - current.lastTime
  if (elapsed > 0) {
    current.velocity = ((offset - current.lastOffset) / elapsed) * 1000
    current.lastOffset = offset
    current.lastTime = time
  }
  if (quiet) {
    return
  }
  if (current.armed && offset >= THRESHOLD) {
    current.armed = false
    triggerSnap()
  } else if (!current.armed && offset < THRESHOLD - REARM) {
    current.armed = true
  }
}

// A nested scroller that has scrolled owns a downward drag until it is back at its own top.
function scrolledBetween(
  target: EventTarget | null,
  scroller: HTMLElement,
  root: HTMLElement
): boolean {
  for (
    let node = target instanceof Element ? target : null;
    node && node !== scroller && node !== root;
  ) {
    if (node.scrollTop > 0) {
      return true
    }
    node = node.parentElement
  }
  return false
}
