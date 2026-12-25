// Focus the user moves with Tab lands inside that key's own task: the keydown marks the task and the next
// macrotask clears it. Focus put back later by code (after a menu or a failed delete) is not marked, though
// `:focus-visible` still matches it after any keyboard use.

let navigating = false
let installed = false

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Tab' || event.metaKey || event.ctrlKey || event.altKey) {
    return
  }
  navigating = true
  setTimeout(() => {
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

/** True while focus is moving because of a Tab the user pressed. */
export function isKeyboardNavigationFocus(): boolean {
  return navigating
}
