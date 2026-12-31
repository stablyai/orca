import { useState } from 'react'
import { currentFocusTarget, returnFocusFromBody } from '@/components/languages/focus-return'

type Opener = { element: HTMLElement | null; label: string | null }

/** What has focus as the dialog opens; for a menu item, which closes with its menu, the menu's button. */
function dialogOpener(): Opener {
  let element = currentFocusTarget()
  for (
    let menu = element?.closest('[role="menu"]');
    menu;
    menu = element?.closest('[role="menu"]')
  ) {
    element = document.getElementById(menu.getAttribute('aria-labelledby') ?? '')
  }
  return { element, label: element?.ariaLabel ?? null }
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
    if (seen.opener?.element?.ariaLabel === seen.opener?.label) {
      returnFocusFromBody(seen.opener?.element)
    }
  }
}
