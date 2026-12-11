import * as React from 'react'

const FOCUS_RING_REVEAL_KEYS = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])

/** Keep real DOM focus on an overlay's auto-focused button while hiding its ring until keyboard navigation or focus change. */
export function useSuppressInitialFocusRing<T extends HTMLElement>({
  onKeyDownCapture,
  onBlurCapture
}: {
  onKeyDownCapture?: React.KeyboardEventHandler<T>
  onBlurCapture?: React.FocusEventHandler<T>
} = {}) {
  const [suppressed, setSuppressed] = React.useState(true)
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
