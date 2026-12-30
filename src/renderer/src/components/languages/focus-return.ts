import { reportFloatingFocus } from '@/components/floating-terminal/focus/floating-terminal-focus-reporting'
import { isXtermHelperTextarea } from '@/components/terminal-pane/input/focus/regular-terminal-focus-ownership'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import { refreshTerminalImeInputContext } from '@/lib/text-input/ime/terminal-ime-input-context-refresh'

/** The element that has focus now, if it is one worth returning to after a dialog closes. */
export function currentFocusTarget(): HTMLElement | null {
  const active = document.activeElement
  return active instanceof HTMLElement && active !== document.body ? active : null
}

/** The focused element if it takes typing. Returning to a button would take keys from the pane. */
export function typingFocusTarget(): HTMLElement | null {
  const target = currentFocusTarget()
  // A web page takes its own keys, also when none of its fields has focus.
  return target?.tagName === 'WEBVIEW' || takesTyping(target) ? target : null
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
  if (!opener || (active && active !== document.body)) {
    return
  }
  const isGuest = opener.tagName === 'WEBVIEW'
  // Electron can still route keys to a page controlled by a phone or retained behind another tab.
  if (isGuest && (opener.style.pointerEvents === 'none' || opener.closest('[inert]'))) {
    return
  }
  if (
    opener.checkVisibility(
      isGuest ? { opacityProperty: true, visibilityProperty: true } : undefined
    )
  ) {
    try {
      opener.focus({ preventScroll: true })
    } catch {
      // WebViewElement.focus() throws once its guest is destroyed (STA-3448).
      return
    }
    // The dialog's removed field gives focusin no relatedTarget, yet macOS keeps its input context (#23864).
    if (isXtermHelperTextarea(opener)) {
      refreshTerminalImeInputContext(opener, {
        onRefocusSkipped: (nextActive) => reportFloatingFocus(nextActive)
      })
    }
  }
}
