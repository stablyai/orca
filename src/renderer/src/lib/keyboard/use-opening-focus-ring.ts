import { useCallback, useRef, useState } from 'react'
import { isKeyboardOrVirtualFocus } from './keyboard-input-modality'

export type OpeningFocusRing = {
  focusFeedback: 'default' | 'border'
  onPointerDown: () => void
  onFocus: () => void
  onBlur: () => void
  onKeyDown: () => void
}

/**
 * Chromium draws :focus-visible on a text input a surface focuses as it opens. That opening focus
 * gets a tinted border; later keyboard focus and typing draw the full ring.
 * `opensFocused` is read once, on mount.
 */
export function useOpeningFocusRing(opensFocused: boolean): OpeningFocusRing {
  const [showFocusRing, setShowFocusRing] = useState(false)
  const openingFocusPendingRef = useRef(opensFocused)
  const leftWindowRef = useRef(false)
  const onFocus = useCallback((): void => {
    const keepFeedback = openingFocusPendingRef.current || leftWindowRef.current
    openingFocusPendingRef.current = false
    leftWindowRef.current = false
    if (!keepFeedback) {
      setShowFocusRing(isKeyboardOrVirtualFocus())
    }
  }, [])
  // Leaving the app also blurs the field; coming back is not a new focus.
  const onBlur = useCallback((): void => {
    leftWindowRef.current = !document.hasFocus()
  }, [])
  const onPointerDown = useCallback((): void => setShowFocusRing(false), [])
  const onKeyDown = useCallback((): void => setShowFocusRing(true), [])
  return {
    focusFeedback: showFocusRing ? 'default' : 'border',
    onPointerDown,
    onFocus,
    onBlur,
    onKeyDown
  }
}
