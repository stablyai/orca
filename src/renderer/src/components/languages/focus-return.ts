import { reportFloatingFocus } from '@/components/floating-terminal/focus/floating-terminal-focus-reporting'
import { isXtermHelperTextarea } from '@/components/terminal-pane/input/focus/regular-terminal-focus-ownership'
import {
  isTextEntryElement,
  refreshTerminalImeInputContext
} from '@/components/terminal-pane/input/ime/terminal-ime-input-context-refresh'

/** The element that has focus now, if it is one worth returning to after a dialog closes. */
export function currentFocusTarget(): HTMLElement | null {
  const active = document.activeElement
  return active instanceof HTMLElement && active !== document.body ? active : null
}

/** Whether keys typed into `element` enter text, however it got focus. */
export function takesTyping(element: HTMLElement | null): element is HTMLElement {
  // Monaco types into a plain div through EditContext.
  return isTextEntryElement(element) || element?.matches('.native-edit-context') === true
}

/** The focused element if it takes typing. Returning to a button would take keys from the pane. */
export function typingFocusTarget(): HTMLElement | null {
  const target = currentFocusTarget()
  return takesTyping(target) ? target : null
}

/** The first candidate still in the document, for a closing dialog to return focus to. */
export function firstConnected(
  ...candidates: (HTMLElement | null | undefined)[]
): HTMLElement | null {
  return candidates.find((candidate) => candidate?.isConnected) ?? null
}

/** For `onCloseAutoFocus`: Radix refocuses only a DialogTrigger, so without one focus falls to the body. */
export function returnFocusFromBody(opener: HTMLElement | null | undefined): void {
  const active = document.activeElement
  if (opener?.isConnected && (!active || active === document.body)) {
    opener.focus({ preventScroll: true })
    // The dialog's removed field gives focusin no relatedTarget, yet macOS keeps its input context (#23864).
    if (isXtermHelperTextarea(opener)) {
      refreshTerminalImeInputContext(opener, {
        onRefocusSkipped: (nextActive) => reportFloatingFocus(nextActive)
      })
    }
  }
}
