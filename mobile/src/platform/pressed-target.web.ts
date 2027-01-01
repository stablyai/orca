const TEXT_FIELD = 'input, textarea, [contenteditable="true"]'
const CONTROL = `a, button, [tabindex], ${TEXT_FIELD}`
// A finger that moves further than this is scrolling or dragging, not tapping.
const TAP_SLOP_PX = 10
// iOS can take a third of a second to turn a tap into its click.
const CLICK_WITHIN_MS = 700

/**
 * A row can move between a finger landing and lifting, and the browser then clicks whatever is under the
 * finger by the end. The click goes to what was pressed instead, and to nothing once that has gone: the next
 * request's Allow can be what took its place.
 */
export function startOpeningWhatWasPressed(): void {
  let pressed: { origin: Element; control: Element | null } | null = null
  let from = { x: 0, y: 0 }
  let liftedAt = 0
  const listen = { capture: true, passive: true }
  const lift = (): void => void (liftedAt = performance.now())
  document.addEventListener(
    'touchstart',
    ({ target, touches }) => {
      // On the target itself: once that is taken away, its events no longer reach the document.
      target?.addEventListener('touchend', lift, { once: true, passive: true })
      pressed =
        touches.length === 1 && target instanceof Element
          ? { origin: target, control: target.closest(CONTROL) }
          : null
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
  document.addEventListener('touchcancel', () => void (pressed = null), listen)
  document.addEventListener(
    'click',
    (event) => {
      const press = pressed
      pressed = null
      if (
        !event.isTrusted ||
        // A keyboard's or a screen reader's.
        event.detail === 0 ||
        press === null ||
        !(event.target instanceof Element) ||
        performance.now() - liftedAt > CLICK_WITHIN_MS
      ) {
        return
      }
      const { control } = press
      const reached = event.target.closest(CONTROL)
      if (
        reached === control ||
        // Beside a control: the browser gives it the tap, which is fine unless it has come under the finger since.
        (control === null &&
          document.elementFromPoint(from.x, from.y)?.closest(CONTROL) !== reached)
      ) {
        return
      }
      event.stopImmediatePropagation()
      event.preventDefault()
      // Its icon or label can be redrawn mid-press.
      const origin = press.origin.isConnected ? press.origin : control
      if (
        !control?.isConnected ||
        !origin ||
        // Shut off since, as a sheet on its way out is.
        control.closest('[inert]') ||
        getComputedStyle(origin).pointerEvents === 'none'
      ) {
        return
      }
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
