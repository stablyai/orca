import * as React from 'react'

const FOCUS_RING_REVEAL_KEYS = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
const KEYBOARD_OPEN_KEYS = new Set([...FOCUS_RING_REVEAL_KEYS, 'Enter', ' '])

let lastInputWasKeyboard = false
let modalityTrackingInstalled = false

function isTextEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable
}

function ensureModalityTracking(): void {
  if (modalityTrackingInstalled || typeof document === 'undefined') {
    return
  }
  modalityTrackingInstalled = true
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (
        FOCUS_RING_REVEAL_KEYS.has(event.key) ||
        (KEYBOARD_OPEN_KEYS.has(event.key) && !isTextEditableTarget(event.target))
      ) {
        lastInputWasKeyboard = true
      }
    },
    true
  )
  document.addEventListener(
    'pointerdown',
    () => {
      lastInputWasKeyboard = false
    },
    true
  )
}

/** Keep real DOM focus on a pointer-opened overlay's auto-focused button while hiding its ring until keyboard navigation or focus change. */
export function useSuppressInitialFocusRing<T extends HTMLElement>({
  onKeyDownCapture,
  onBlurCapture
}: {
  onKeyDownCapture?: React.KeyboardEventHandler<T>
  onBlurCapture?: React.FocusEventHandler<T>
} = {}) {
  ensureModalityTracking()
  const [suppressed, setSuppressed] = React.useState(() => !lastInputWasKeyboard)
  const readyRef = React.useRef(false)

  React.useEffect(() => {
    readyRef.current = true
    return () => {
      readyRef.current = false
    }
  }, [])

  return {
    'data-suppress-initial-focus-ring': suppressed ? '' : undefined,
    onKeyDownCapture: (event: React.KeyboardEvent<T>) => {
      if (suppressed && FOCUS_RING_REVEAL_KEYS.has(event.key)) {
        setSuppressed(false)
      }
      onKeyDownCapture?.(event)
    },
    onBlurCapture: (event: React.FocusEvent<T>) => {
      if (
        suppressed &&
        readyRef.current &&
        event.target !== event.currentTarget &&
        event.relatedTarget !== null
      ) {
        setSuppressed(false)
      }
      onBlurCapture?.(event)
    }
  }
}
