/**
 * Gent: focus rings only when focus was moved by keyboard navigation.
 *
 * Chromium draws :focus-visible on a text field however it got focus, and on a control focused by
 * a click as soon as any key is pressed. So Orca's rings showed when Orca focused a field on open
 * (Orca issue 42088) and after a click followed by any key (the activity bell, 42143, 49965).
 *
 * This marks every focused element with `data-quiet-focus` unless a navigation key (Tab, arrows,
 * Home, End, Page Up/Down) moved focus to it. main.css makes the `focus-visible:` variant and
 * Orca's own :focus-visible rules skip marked elements. An element that gets focus back without a
 * click in between (Escape closing its menu, the window coming back to the front) keeps the state
 * it had, so a menu opened from the keyboard still returns a ring to its trigger.
 */
export const QUIET_FOCUS_ATTRIBUTE = 'data-quiet-focus'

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

// Focus that lands this soon after a navigation key came from it: Tab's own focus move, and
// lists that move focus a frame later.
const NAVIGATION_FOCUS_WINDOW_MS = 150

type FocusState = { quiet: boolean; blurredAt: number }

let dispose: (() => void) | null = null

export function installKeyboardFocusRings(): () => void {
  if (dispose) {
    return dispose
  }
  let navigationKeyAt = Number.NEGATIVE_INFINITY
  let pointerAt = Number.NEGATIVE_INFINITY
  const states = new WeakMap<Element, FocusState>()

  const mark = (element: Element, quiet: boolean): void => {
    // toggleAttribute is a no-op when unchanged, so refocusing costs no restyle.
    element.toggleAttribute(QUIET_FOCUS_ATTRIBUTE, quiet)
    states.set(element, { quiet, blurredAt: Number.POSITIVE_INFINITY })
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!NAVIGATION_KEYS.has(event.key) || event.isComposing) {
      return
    }
    // Ctrl+Tab and Cmd+Tab switch tabs or apps; they do not walk focus.
    if (event.key === 'Tab' && (event.ctrlKey || event.metaKey)) {
      return
    }
    navigationKeyAt = performance.now()
  }

  const onPointerDown = (): void => {
    pointerAt = performance.now()
    navigationKeyAt = Number.NEGATIVE_INFINITY
    // A click on the element that already has focus fires no focusin; quiet it here.
    const active = document.activeElement
    if (active && active !== document.body) {
      queueMicrotask(() => {
        if (document.activeElement === active) {
          mark(active, true)
        }
      })
    }
  }

  const onFocusIn = (event: FocusEvent): void => {
    const element = event.target
    if (!(element instanceof Element)) {
      return
    }
    const now = performance.now()
    if (now - navigationKeyAt <= NAVIGATION_FOCUS_WINDOW_MS) {
      mark(element, false)
      return
    }
    // Focus coming back with no click since it left keeps the state it had.
    const previous = states.get(element)
    const returning =
      previous !== undefined &&
      Number.isFinite(previous.blurredAt) &&
      previous.blurredAt > pointerAt
    mark(element, returning ? previous.quiet : true)
  }

  const onFocusOut = (event: FocusEvent): void => {
    const element = event.target
    if (!(element instanceof Element)) {
      return
    }
    const state = states.get(element)
    if (state) {
      state.blurredAt = performance.now()
    }
  }

  // Capture on window so no handler that stops propagation can hide an event from us.
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('focusin', onFocusIn, true)
  window.addEventListener('focusout', onFocusOut, true)
  dispose = () => {
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('focusin', onFocusIn, true)
    window.removeEventListener('focusout', onFocusOut, true)
    dispose = null
  }
  return dispose
}
