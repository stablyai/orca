import { useState } from 'react'
import { currentFocusTarget, returnFocusFromBody } from '@/components/languages/focus-return'

type Opener = { element: HTMLElement | null; label: string | null }

const labelOf = (element: HTMLElement | null | undefined): string | null =>
  element?.ariaLabel ?? (element instanceof HTMLButtonElement ? element.textContent : null)

/** What has focus as the dialog opens; for a menu item, which closes with its menu, the menu's button (or context menu). */
function dialogOpener(): Opener {
  let element = currentFocusTarget()
  for (
    let menu = element?.closest('[role="menu"]');
    menu;
    menu = element?.closest('[role="menu"]')
  ) {
    const labelledBy = menu.getAttribute('aria-labelledby')
    if (!labelledBy) {
      const triggers = document.querySelectorAll<HTMLElement>(
        '[data-slot="context-menu-trigger"][data-state="open"]'
      )
      element = triggers.length === 1 ? triggers[0] : null
      break
    }
    element = document.getElementById(labelledBy)
  }
  return { element, label: labelOf(element) }
}

/** The Enter or Space that closed the dialog can still be held: only a new press may answer its opener. */
function ignoreHeldKeyUntilPressed(opener: HTMLElement): void {
  const done = new AbortController()
  const options = { capture: true, signal: done.signal }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return
    }
    if (!event.repeat) {
      return done.abort()
    }
    event.preventDefault()
    event.stopPropagation()
  }
  opener.addEventListener('keydown', onKeyDown, options)
  opener.addEventListener('blur', () => done.abort(), options)
}

/** `onCloseAutoFocus` for a dialog without a trigger: back to its opener, if that is still there and nothing else took focus. */
export function useDialogFocusReturn(open: boolean): () => void {
  // Read while rendering: by the dialog's own open event a menu item can already be gone.
  const [seen, setSeen] = useState<{ open: boolean; opener: Opener | null }>({
    open: false,
    opener: null
  })
  if (seen.open !== open) {
    setSeen({ open, opener: open ? dialogOpener() : seen.opener })
  }
  return () => {
    // The dialog can turn its opener into another button, such as Generate into Stop.
    const element = seen.opener?.element
    if (labelOf(element) === seen.opener?.label) {
      returnFocusFromBody(element)
      if (element && element === document.activeElement) {
        ignoreHeldKeyUntilPressed(element)
      }
    }
  }
}
