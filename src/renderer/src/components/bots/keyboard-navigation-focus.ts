// Focus the user moves with Tab or a list's row keys lands inside that key's own task: the keydown marks
// the task and the next macrotask clears it. Focus put back later by code (after a menu or a failed delete)
// is not marked, though `:focus-visible` still matches it after any keyboard use.

const ROW_NAVIGATION_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End'])

let navigating = false
let clearTimer: ReturnType<typeof setTimeout> | null = null
let installed = false

function onKeyDown(event: KeyboardEvent): void {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    (event.key !== 'Tab' && (event.shiftKey || !ROW_NAVIGATION_KEYS.has(event.key)))
  ) {
    return
  }
  navigating = true
  if (clearTimer !== null) {
    clearTimeout(clearTimer)
  }
  clearTimer = setTimeout(() => {
    clearTimer = null
    navigating = false
  }, 0)
}

/** One capture listener on the window, added on first use and kept. */
export function trackKeyboardNavigation(): void {
  if (installed) {
    return
  }
  installed = true
  window.addEventListener('keydown', onKeyDown, true)
}

/** True while focus is moving because of a Tab or row navigation key the user pressed. */
export function isKeyboardNavigationFocus(): boolean {
  return navigating
}
