// 'virtual' is focus moved by assistive tech (e.g. VoiceOver), which sends no DOM input first.
type FocusModality = 'keyboard' | 'pointer' | 'virtual'

let modality: FocusModality | null = null
let lastPointerWasTouch = false
let inputSinceLastFocus = false
let windowBlurredSinceLastFocus = false
let scriptFocusDepth = 0
let stopTracking: (() => void) | null = null
let keyboardFocusMarked = false

// Why: CSS :focus-visible also matches rows a pointer-opened menu focuses on hover; this marks real keyboard use.
function markKeyboardFocus(keyboard: boolean): void {
  if (keyboard !== keyboardFocusMarked) {
    keyboardFocusMarked = keyboard
    document.documentElement.toggleAttribute('data-keyboard-focus', keyboard)
  }
}

function setModality(next: FocusModality): void {
  modality = next
  markKeyboardFocus(next !== 'pointer')
}

// Why: menus focus the hovered row by script, so after keyboard use a ring would follow the mouse.
// Only the ring marker clears; the modality (and keyboard-only tooltips) waits for a press.
function onPointerMove(event: PointerEvent): void {
  if (keyboardFocusMarked && event.pointerType === 'mouse') {
    markKeyboardFocus(false)
  }
}

function onKeyDown(event: KeyboardEvent): void {
  inputSinceLastFocus = true
  lastPointerWasTouch = false
  // Shortcuts like Cmd+, are commands, not keyboard navigation.
  if (!event.metaKey && !event.ctrlKey && !event.altKey) {
    setModality('keyboard')
  }
}

function onPointerDown(event: MouseEvent): void {
  inputSinceLastFocus = true
  setModality('pointer')
  // The mousedown a tap emulates after its pointerdown carries no pointer type; keep the tap's.
  if ('pointerType' in event) {
    lastPointerWasTouch = event.pointerType === 'touch'
  }
}

// A press has moved focus once its release task ends (a <label> click focuses its control after
// pointerup and click listeners); later focus without new input isn't the pointer's.
function onPointerUp(): void {
  setTimeout(() => {
    inputSinceLastFocus = false
  }, 0)
}

function onFocusIn(): void {
  // Focus with no input, not moved by our own scripts, and not the window regaining focus came from assistive tech.
  if (!inputSinceLastFocus && !windowBlurredSinceLastFocus && scriptFocusDepth === 0) {
    setModality('virtual')
  }
  inputSinceLastFocus = false
  windowBlurredSinceLastFocus = false
}

function startTracking(target: Window & typeof globalThis): () => void {
  const onWindowBlur = (event: FocusEvent): void => {
    if (event.target === target) {
      windowBlurredSinceLastFocus = true
    }
  }
  const prototype = target.HTMLElement.prototype
  const nativeFocus = prototype.focus
  // Script focus (e.g. an overlay returning focus to its trigger) keeps the modality that caused it.
  const trackedFocus = function (this: HTMLElement, options?: FocusOptions): void {
    scriptFocusDepth += 1
    try {
      nativeFocus.call(this, options)
    } finally {
      scriptFocusDepth -= 1
    }
  }
  prototype.focus = trackedFocus
  // Capture on window so handlers that stop propagation can't hide the input.
  target.addEventListener('keydown', onKeyDown, true)
  target.addEventListener('pointerdown', onPointerDown, true)
  target.addEventListener('mousedown', onPointerDown, true)
  target.addEventListener('pointerup', onPointerUp, true)
  target.addEventListener('pointermove', onPointerMove, true)
  // A touch that turns into a scroll ends with pointercancel instead of pointerup.
  target.addEventListener('pointercancel', onPointerUp, true)
  target.addEventListener('focusin', onFocusIn, true)
  target.addEventListener('blur', onWindowBlur, true)
  return () => {
    target.removeEventListener('keydown', onKeyDown, true)
    target.removeEventListener('pointerdown', onPointerDown, true)
    target.removeEventListener('mousedown', onPointerDown, true)
    target.removeEventListener('pointerup', onPointerUp, true)
    target.removeEventListener('pointermove', onPointerMove, true)
    target.removeEventListener('pointercancel', onPointerUp, true)
    target.removeEventListener('focusin', onFocusIn, true)
    target.removeEventListener('blur', onWindowBlur, true)
    keyboardFocusMarked = false
    target.document.documentElement.removeAttribute('data-keyboard-focus')
    if (prototype.focus === trackedFocus) {
      prototype.focus = nativeFocus
    }
  }
}

export function stopFocusModalityTracking(): void {
  stopTracking?.()
  stopTracking = null
}

if (
  typeof window !== 'undefined' &&
  typeof window.addEventListener === 'function' &&
  typeof window.HTMLElement === 'function'
) {
  stopTracking = startTracking(window)
}

if (import.meta.hot) {
  import.meta.hot.dispose(stopFocusModalityTracking)
}

/** Whether the latest press was a touch (e.g. the tap that just opened a menu), not a click or key. */
export function lastPressWasTouch(): boolean {
  return modality === 'pointer' && lastPointerWasTouch
}

/**
 * Whether keyboard or assistive-tech focus is current and no mouse has moved since. Unlike
 * isKeyboardOrVirtualFocus, a mouse move clears it, so focus a hover moves by script reads false.
 */
export function isKeyboardFocusMarked(): boolean {
  return keyboardFocusMarked
}

/** Whether the latest focus came from keyboard navigation or assistive tech, not a pointer. */
export function isKeyboardOrVirtualFocus(): boolean {
  return modality === 'keyboard' || modality === 'virtual'
}
