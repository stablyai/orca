const CONTROL = 'a, button, [tabindex]'
// iOS can take a third of a second to turn a tap into its click.
const CLICK_WITHIN_MS = 700

/**
 * A row can move between a finger landing and lifting, and the browser then clicks whatever is under the
 * finger by the end. The click goes to what was pressed instead.
 */
export function startOpeningWhatWasPressed(): void {
  let pressed: Element | null = null
  let liftedAt = 0
  const listen = { capture: true, passive: true }
  document.addEventListener(
    'touchstart',
    ({ target, touches }) => {
      pressed = touches.length === 1 && target instanceof Element ? target : null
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
    },
    { capture: true }
  )
}
