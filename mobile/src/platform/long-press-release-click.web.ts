// The browser clicks whatever is under the finger when it lifts, such as a sheet the long press raised there.
const RELEASE_CLICK_WINDOW_MS = 600
const RELEASE_MOUSE_EVENTS = ['mousedown', 'mouseup', 'click'] as const

export function ignoreLongPressReleaseClick(): void {
  let expiry: ReturnType<typeof setTimeout> | undefined
  function stop(): void {
    clearTimeout(expiry)
    for (const type of RELEASE_MOUSE_EVENTS) {
      window.removeEventListener(type, swallow, true)
    }
    window.removeEventListener('pointerdown', stop, true)
    window.removeEventListener('pointerup', released, true)
    window.removeEventListener('pointercancel', released, true)
  }
  function swallow(event: Event): void {
    event.preventDefault()
    event.stopPropagation()
    if (event.type === 'click') {
      stop()
    }
  }
  // Not every browser clicks after a long press, so the guard lapses soon after the lift.
  function released(): void {
    clearTimeout(expiry)
    expiry = setTimeout(stop, RELEASE_CLICK_WINDOW_MS)
  }
  for (const type of RELEASE_MOUSE_EVENTS) {
    window.addEventListener(type, swallow, true)
  }
  window.addEventListener('pointerdown', stop, true)
  window.addEventListener('pointerup', released, true)
  window.addEventListener('pointercancel', released, true)
}
