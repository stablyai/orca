import { useLayoutEffect, useRef, useState } from 'react'

/** After a pick or shortcut open, focus the composer unless an outside click already moved focus elsewhere. */
export function useNativeChatPickerFocusReturn(
  focusComposer: (() => void) | undefined,
  restoreDisappearingTrigger = false
): {
  triggerRef: React.RefObject<HTMLButtonElement | null>
  notePick: () => void
  noteReturnToComposer: () => void
  clearReturnToComposer: () => void
  onInteractOutside: (event: Event) => void
  onCloseAutoFocus: (event: Event) => void
} {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const picked = useRef(false)
  const returnToComposer = useRef(false)
  const interactedOutside = useRef(false)
  const [returnAfterClose, setReturnAfterClose] = useState(false)
  useLayoutEffect(() => {
    if (!returnAfterClose) {
      return
    }
    setReturnAfterClose(false)
    const trigger = triggerRef.current
    // The closed layout may have removed More after the pane expanded.
    if (trigger?.isConnected && !trigger.closest('[inert], [aria-hidden="true"]')) {
      trigger.focus()
    } else {
      focusComposer?.()
    }
  }, [returnAfterClose, focusComposer])
  return {
    triggerRef,
    notePick: () => {
      picked.current = true
    },
    noteReturnToComposer: () => {
      returnToComposer.current = true
    },
    clearReturnToComposer: () => {
      returnToComposer.current = false
    },
    onInteractOutside: (event: Event) => {
      // Radix also reports trigger presses, which only close the surface.
      if (!(event.target instanceof Node && triggerRef.current?.contains(event.target))) {
        interactedOutside.current = true
      }
    },
    onCloseAutoFocus: (event: Event) => {
      const used = picked.current
      const shouldReturnToComposer = used || returnToComposer.current
      // Read after the click that closed it has settled its own focus.
      const focusedElsewhere =
        interactedOutside.current &&
        document.activeElement !== null &&
        document.activeElement !== document.body
      picked.current = false
      returnToComposer.current = false
      interactedOutside.current = false
      if (event.defaultPrevented || focusedElsewhere) {
        return
      }
      if (restoreDisappearingTrigger && !shouldReturnToComposer) {
        event.preventDefault()
        setReturnAfterClose(true)
        return
      }
      if (!shouldReturnToComposer || !focusComposer) {
        return
      }
      event.preventDefault()
      focusComposer()
    }
  }
}
