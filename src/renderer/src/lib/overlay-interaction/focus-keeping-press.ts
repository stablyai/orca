import type { MouseEvent as ReactMouseEvent } from 'react'

/** Marks a control whose presses leave focus where it is, so outside-press focus release skips it. */
export const KEEPS_FOCUS_ATTRIBUTE = 'data-keeps-focus'

/** Spread on a control so a mouse press leaves focus where it is; keyboard activation still focuses it. */
export const keepFocusPressProps = {
  [KEEPS_FOCUS_ATTRIBUTE]: '',
  onMouseDown: (event: ReactMouseEvent) => event.preventDefault()
}

// Pane surfaces: the workbench (terminal hosts included), the floating terminal panel and Activity's terminal slots.
const PANE_SURFACE_SELECTOR =
  '[data-terminal-workbench-container], [data-floating-terminal-panel], [data-activity-terminal-slot-id]'

/**
 * For sidebar and titlebar chrome: a press keeps focus only while it is in a pane (terminal, editor,
 * chat), which the press can't unmount. Focus anywhere else moves to the control as usual, so a
 * field in a sidebar or its portals blurs (and saves) before the press closes or swaps it.
 */
export const keepPaneFocusPressProps = {
  [KEEPS_FOCUS_ATTRIBUTE]: '',
  onMouseDown: (event: ReactMouseEvent) => {
    if (document.activeElement?.closest(PANE_SURFACE_SELECTOR)) {
      event.preventDefault()
    }
  }
}

const FOCUS_OWNER_SELECTOR = 'button, input, textarea, select, a[href], [tabindex]'

/** `keepPaneFocusPressProps` for a surface's empty space: controls inside it take focus as usual. */
export const keepPaneFocusBackgroundPressProps = {
  [KEEPS_FOCUS_ATTRIBUTE]: 'background',
  onMouseDown: (event: ReactMouseEvent) => {
    if (isFocusKeepingPress(event.target)) {
      keepPaneFocusPressProps.onMouseDown(event)
    }
  }
}

function isInFocusKeeper(target: Element): boolean {
  const keeper = target.closest(`[${KEEPS_FOCUS_ATTRIBUTE}]`)
  if (keeper?.getAttribute(KEEPS_FOCUS_ATTRIBUTE) !== 'background') {
    return keeper !== null
  }
  return target.closest(FOCUS_OWNER_SELECTOR)?.contains(keeper) !== false
}

type PointerPress = Pick<MouseEvent, 'button' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>

export function isTabCloseClick(press: PointerPress): boolean {
  return press.button === 0 && press.shiftKey && !press.metaKey && !press.ctrlKey && !press.altKey
}

export function isFocusKeepingPress(target: EventTarget | null, press?: PointerPress): boolean {
  return (
    target instanceof Element &&
    (isInFocusKeeper(target) ||
      (press !== undefined &&
        (press.button === 1 || isTabCloseClick(press)) &&
        target.closest('[data-closes-on-middle-click="true"]') !== null))
  )
}
