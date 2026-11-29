// Tells focus the user moved with the keyboard from focus moved by code. A browser moves focus for Tab or
// an arrow key inside that key's own task, so a navigation keydown marks the task and the next macrotask
// clears it; focus put back later (after a dialog, a menu's Escape, a row leaving) is not marked.
// `:focus-visible` can't tell them apart: script focus after keyboard use matches it too.

const NAVIGATION_KEYS = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])

let navigating = false
let clearTimer: ReturnType<typeof setTimeout> | null = null
let installed = false

function clear(): void {
  navigating = false
  if (clearTimer !== null) {
    clearTimeout(clearTimer)
    clearTimer = null
  }
}

function onKeyDown(event: KeyboardEvent): void {
  // Plain keys only (Shift+Tab included): Cmd/Ctrl/Alt combinations are app and browser shortcuts.
  if (event.metaKey || event.ctrlKey || event.altKey || !NAVIGATION_KEYS.has(event.key)) {
    return
  }
  navigating = true
  if (clearTimer === null) {
    clearTimer = setTimeout(clear, 0)
  }
}

/** Capture listeners on the window, added on first use and kept: one Set lookup a key. A press or the
 *  window losing focus ends a navigation at once, so a key just before a click never counts for it. */
export function trackKeyboardNavigation(): void {
  if (installed || typeof window === 'undefined') {
    return
  }
  installed = true
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('pointerdown', clear, true)
  window.addEventListener('blur', clear)
}

/** True while focus is moving because of a navigation key the user pressed. */
export function isKeyboardNavigationFocus(): boolean {
  return navigating
}
