import {
  isAgentInputFocusTarget,
  isAgentInputMovingFocus
} from '@/components/browser-pane/host-guest/input/agent-input-focus-guard'

/** Agent browser input borrows focus and returns it; an open overlay and its owner must not read that as the user leaving. */
export function ignoreAgentInputFocusOutside<E extends Event>(
  handler?: (event: E) => void
): (event: E) => void {
  return (event) => {
    if (event.type === 'dismissableLayer.focusOutside' && isAgentInputFocusTarget(event.target)) {
      event.preventDefault()
      return
    }
    handler?.(event)
  }
}

/** Radix menus close on window blur with no cancellable callback; the current event tells that apart from Escape or a pick. */
export function ignoreAgentInputWindowBlur(
  setOpen: (open: boolean) => void
): (open: boolean) => void {
  return (open) => {
    const closedByWindowBlur = window.event?.type === 'blur' && window.event.target === window
    if (open || !closedByWindowBlur || !isAgentInputMovingFocus()) {
      setOpen(open)
    }
  }
}
