import { hostOs } from './host-os.web'

// A finger that moves further than this is scrolling or dragging, not tapping.
const TAP_SLOP_PX = 10
// A finger down longer than this is a long press.
const LONG_PRESS_MS = 400
// A glide scrolls every frame, and a slow phone's frames are long.
const GLIDING_MS = 250
// A tap's click lands right behind its lift.
const CLICK_MS = 50
// One that comes this much later still belongs to a tap answered here.
const LATE_CLICK_MS = 500

type Tap = { target: Element; x: number; y: number; down: TouchEvent }

function sendClick({ target, x, y }: Tap): void {
  if (!target.isConnected || target.closest('[inert]')) {
    return
  }
  const place = { clientX: x, clientY: y, detail: 1 }
  const send = (type: string): boolean =>
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        ...place
      })
    )
  if (send('mousedown')) {
    const field = target.closest<HTMLElement>('input, textarea, [contenteditable]')
    if (field) {
      field.focus()
    } else if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  }
  send('mouseup')
  send('click')
}

/**
 * Chromium spends a tap on stopping whatever glides, wherever the tap lands, and sends no click. Outside the
 * gliding list the tap was meant for what it landed on, as in a native app, so it gets its click here.
 */
export function startTappingBesideGlides(): void {
  if (hostOs() !== 'android') {
    return
  }
  const scrolledAt = new WeakMap<EventTarget, number>()
  let lastScrollAt = Number.NEGATIVE_INFINITY
  // The finger that is down, while it may still be tapping.
  let tap: Tap | null = null
  let lastDown: TouchEvent | null = null
  // The last tap, until its click comes.
  let lifted: Tap | null = null
  let answeredAt = Number.NEGATIVE_INFINITY
  const listen = { capture: true, passive: true }
  const isRecent = (at = Number.NEGATIVE_INFINITY): boolean => performance.now() - at < GLIDING_MS
  const isInGlide = (target: Element): boolean => {
    for (let node: Node | null = target; node; node = node.parentNode) {
      if (isRecent(scrolledAt.get(node))) {
        return true
      }
    }
    return false
  }
  document.addEventListener(
    'scroll',
    ({ target }) => {
      lastScrollAt = performance.now()
      if (target) {
        scrolledAt.set(target, lastScrollAt)
      }
    },
    listen
  )
  document.addEventListener(
    'touchstart',
    (down) => {
      const { target, touches } = down
      lastDown = down
      answeredAt = Number.NEGATIVE_INFINITY
      tap =
        touches.length === 1 &&
        target instanceof Element &&
        isRecent(lastScrollAt) &&
        !isInGlide(target)
          ? { target, x: touches[0].clientX, y: touches[0].clientY, down }
          : null
    },
    listen
  )
  document.addEventListener(
    'touchmove',
    ({ touches: [touch] }) => {
      if (tap && Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) > TAP_SLOP_PX) {
        tap = null
      }
    },
    listen
  )
  document.addEventListener('touchcancel', () => void (tap = null), listen)
  document.addEventListener(
    'touchend',
    (up) => {
      const ended = tap
      tap = null
      if (!ended || up.timeStamp - ended.down.timeStamp > LONG_PRESS_MS) {
        return
      }
      lifted = ended
      setTimeout(() => {
        if (lifted !== ended) {
          return
        }
        lifted = null
        if (ended.down.defaultPrevented || up.defaultPrevented) {
          return
        }
        if (lastDown === ended.down) {
          answeredAt = performance.now()
        }
        sendClick(ended)
      }, CLICK_MS)
    },
    listen
  )
  document.addEventListener(
    'click',
    (event) => {
      // A keyboard's or a screen reader's.
      if (!event.isTrusted || event.detail === 0) {
        return
      }
      lifted = null
      if (performance.now() - answeredAt < LATE_CLICK_MS) {
        // The browser's own, too late: this tap has had its click.
        answeredAt = Number.NEGATIVE_INFINITY
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    },
    true
  )
}
