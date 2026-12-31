import { hostOs } from './host-os.web'

// A finger that moves further than this is scrolling or dragging, not tapping.
const TAP_SLOP_PX = 10
// A finger down longer than this is a long press.
const LONG_PRESS_MS = 400
// A glide scrolls every frame, and a slow phone's frames are long.
const GLIDING_MS = 250
// A tap's click lands right behind its lift.
const CLICK_MS = 50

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
  let tap: Tap | null = null
  let sent = false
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
      sent = false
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
      const lifted = tap
      if (!lifted || up.timeStamp - lifted.down.timeStamp > LONG_PRESS_MS) {
        return
      }
      setTimeout(() => {
        if (tap === lifted && !lifted.down.defaultPrevented && !up.defaultPrevented) {
          sent = true
          sendClick(lifted)
        }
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
      tap = null
      if (sent) {
        // The browser's own, too late: this tap has had its click.
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    },
    true
  )
}
