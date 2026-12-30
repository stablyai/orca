/** Frames an address-bar grab keeps retrying after the bar took focus, against delayed focus theft. */
export const ADDRESS_BAR_FOCUS_FRAMES = 6
/** Frames a grab that never took focus waits for the bar to become focusable (pane mount, closing menu, OS focus return). */
export const ADDRESS_BAR_FOCUS_WAIT_FRAMES = 60

export type AddressBarFocusGrab = {
  /** Focus the bar; the caller reports whether the bar now holds focus. */
  focusBar: () => boolean
  /** The bar input, or null while it is not mounted. */
  getInput: () => HTMLInputElement | null
  /** Called once when the grab ends, whether it took focus or gave up. */
  onEnd: () => void
}

/**
 * Grab focus for the address bar and hold it against delayed focus theft.
 * Returns a canceller; cancelling an ended grab is a no-op.
 */
export function runAddressBarFocusGrab({
  focusBar,
  getInput,
  onEnd
}: AddressBarFocusGrab): () => void {
  let cancelled = false
  let frameId = 0
  // Why separate: a bar that only became focusable late still gets the full theft guard once it holds focus.
  let waited = 0
  let guard = 0
  let firstStep = true
  let tookFocus = false

  const cancel = (): void => {
    if (cancelled) {
      return
    }
    cancelled = true
    window.cancelAnimationFrame(frameId)
    window.removeEventListener('pointerdown', stopBeforeFocus, true)
    window.removeEventListener('keydown', stopBeforeFocus, true)
    onEnd()
  }
  // Why: before the bar takes focus the wait covers menu closes and slow mounts, so a press or a key means the user has moved on.
  const stopBeforeFocus = (): void => {
    if (!tookFocus) {
      cancel()
    }
  }
  const step = (): void => {
    if (cancelled) {
      return
    }
    const input = getInput()
    // Retry only after focus theft; retaking an already-focused bar would reset the caret over new typing.
    if (input !== null && (firstStep || document.activeElement !== input)) {
      focusBar()
    }
    firstStep = false
    if (input !== null && document.activeElement === input) {
      tookFocus = true
    }
    if (tookFocus) {
      guard += 1
      if (guard < ADDRESS_BAR_FOCUS_FRAMES) {
        frameId = window.requestAnimationFrame(step)
      } else {
        cancel()
      }
      return
    }
    waited += 1
    if (waited < ADDRESS_BAR_FOCUS_WAIT_FRAMES) {
      frameId = window.requestAnimationFrame(step)
    } else {
      cancel()
    }
  }
  window.addEventListener('pointerdown', stopBeforeFocus, true)
  window.addEventListener('keydown', stopBeforeFocus, true)
  // Take focus synchronously so immediate URL-follow guards see the edit as active before writing guest state.
  step()
  return cancel
}
