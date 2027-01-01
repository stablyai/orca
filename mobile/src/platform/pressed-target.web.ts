const TEXT_FIELD = 'input, textarea, [contenteditable="true"]'
const CONTROL = `a, button, [tabindex], ${TEXT_FIELD}`
// A finger that moves further than this is scrolling or dragging, not tapping.
const TAP_SLOP_PX = 10
// iOS can take a third of a second to turn a tap into its click.
const CLICK_WITHIN_MS = 700

/**
 * A row can move between a finger landing and lifting, and the browser then clicks whatever is under the
 * finger by the end. The click goes to what was pressed instead.
 */
export function startOpeningWhatWasPressed(): void {
  let pressed: Element | null = null
  let from = { x: 0, y: 0 }
  let liftedAt = 0
  const listen = { capture: true, passive: true }
  document.addEventListener(
    'touchstart',
    ({ target, touches }) => {
      pressed = touches.length === 1 && target instanceof Element ? target : null
      from = { x: touches[0].clientX, y: touches[0].clientY }
    },
    listen
  )
  document.addEventListener(
    'touchmove',
    ({ touches: [touch] }) => {
      if (Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > TAP_SLOP_PX) {
        pressed = null
      }
    },
    listen
  )
  document.addEventListener('touchend', () => void (liftedAt = performance.now()), listen)
  document.addEventListener('touchcancel', () => void (pressed = null), listen)
  document.addEventListener(
    'click',
    (event) => {
      const origin = pressed
      pressed = null
      const control = origin?.closest(CONTROL)
      if (
        !event.isTrusted ||
        // A keyboard's or a screen reader's.
        event.detail === 0 ||
        !origin?.isConnected ||
        !control ||
        !(event.target instanceof Element) ||
        event.target.closest(CONTROL) === control ||
        performance.now() - liftedAt > CLICK_WITHIN_MS ||
        // Shut off since, as a sheet on its way out is.
        control.closest('[inert]') ||
        getComputedStyle(origin).pointerEvents === 'none'
      ) {
        return
      }
      event.stopImmediatePropagation()
      event.preventDefault()
      const { clientX, clientY } = event
      origin.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX, clientY })
      )
      // A field takes the focus on mousedown, and that went to what the lift landed on. After the click, so an
      // editor that puts its own caret where it was tapped still does.
      if (control instanceof HTMLElement && control.matches(TEXT_FIELD)) {
        control.focus({ preventScroll: true })
      }
    },
    { capture: true }
  )
}
