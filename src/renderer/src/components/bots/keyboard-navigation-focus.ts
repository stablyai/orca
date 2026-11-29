// What the user is doing, for focus moves that must tell the user's intent from the app's:
// - Focus the user moved with the keyboard: a browser moves focus for Tab or an arrow key inside that key's
//   own task, so a navigation keydown marks the task and the next macrotask clears it; focus put back
//   later (after a dialog, a menu's Escape, a row leaving) is not marked. `:focus-visible` can't tell them
//   apart: script focus after keyboard use matches it too.
// - A pointer press in progress: focus a press takes away (to the page, on an empty spot) is the user's.
// - Any key or press at all: a deferred focus fallback that a user action overtook must not run.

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
let pressing = false
let inputs = 0
let clearTimer: ReturnType<typeof setTimeout> | null = null
let installed = false

function clear(): void {
  navigating = false
  pressing = false
  if (clearTimer !== null) {
    clearTimeout(clearTimer)
    clearTimer = null
  }
}

function clearSoon(): void {
  if (clearTimer === null) {
    clearTimer = setTimeout(clear, 0)
  }
}

/** Arrows, Home and End move the caret in a text field, not focus. */
function editable(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(
      target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
    )
  )
}

function onKeyDown(event: KeyboardEvent): void {
  inputs += 1
  // Plain keys only (Shift+Tab included): Cmd/Ctrl/Alt combinations are app and browser shortcuts.
  if (event.metaKey || event.ctrlKey || event.altKey || !NAVIGATION_KEYS.has(event.key)) {
    return
  }
  if (event.key !== 'Tab' && editable(event.target)) {
    return
  }
  navigating = true
  clearSoon()
}

function onPointerDown(): void {
  inputs += 1
  // A press ends any navigation at once, so a key just before a click never counts for it.
  clear()
  pressing = true
  clearSoon()
}

/** Capture listeners on the window, added on first use and kept: a counter and a Set lookup a key. The
 *  window losing focus ends a navigation or press at once. */
export function trackKeyboardNavigation(): void {
  if (installed || typeof window === 'undefined') {
    return
  }
  installed = true
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('blur', clear)
}

/** True while focus is moving because of a navigation key the user pressed. */
export function isKeyboardNavigationFocus(): boolean {
  return navigating
}

/** True inside the task of a pointer press. */
export function isPointerPress(): boolean {
  return pressing
}

/** Counts the user's keys and presses: a fallback scheduled at one count is stale at another. */
export function userInputCount(): number {
  return inputs
}
