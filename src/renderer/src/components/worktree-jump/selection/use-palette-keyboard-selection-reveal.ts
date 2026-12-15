import { useLayoutEffect, useRef, type RefObject } from 'react'
import type React from 'react'

const ENABLED_ITEM = '[cmdk-item]:not([aria-disabled="true"])'
const MOVE_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])
const VIM_MOVE_KEYS = new Set(['n', 'j', 'p', 'k'])

/**
 * Keeps a keyboard-selected row in view. cmdk scrolls before our controlled value lands, so a
 * wrap left the new row off-screen. The first row shows the list from its top, heading included.
 */
export function usePaletteKeyboardSelectionReveal(
  listRef: RefObject<HTMLElement | null>,
  selectedItemId: string
): {
  onKeyDown: (event: React.KeyboardEvent) => void
  onPointerMove: () => void
} {
  const keyboardMoveRef = useRef(false)
  useLayoutEffect(() => {
    const list = listRef.current
    if (!keyboardMoveRef.current || !list || !selectedItemId) {
      return
    }
    keyboardMoveRef.current = false
    const selected = list.querySelector(`[cmdk-item][data-value="${CSS.escape(selectedItemId)}"]`)
    if (selected === list.querySelector(ENABLED_ITEM)) {
      list.scrollTop = 0
    } else {
      selected?.scrollIntoView({ block: 'nearest' })
    }
  }, [listRef, selectedItemId])
  return {
    // Bubble phase on the cmdk root: keys the emoji picker or Filter menu claimed never get here.
    onKeyDown: (event) => {
      keyboardMoveRef.current =
        !event.defaultPrevented &&
        !event.nativeEvent.isComposing &&
        (MOVE_KEYS.has(event.key) || (event.ctrlKey && VIM_MOVE_KEYS.has(event.key)))
    },
    // A key that moved nothing must not make the next hover selection scroll the list.
    onPointerMove: () => {
      keyboardMoveRef.current = false
    }
  }
}
