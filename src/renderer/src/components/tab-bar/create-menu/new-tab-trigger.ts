import { useCallback, useMemo, useRef, type RefObject } from 'react'

/** The tab bar's "+" button and which open of its menu is the current one. */
export type NewTabTrigger = {
  ref: RefObject<HTMLButtonElement | null>
  /** Counts the menu's opens, so a pick belongs only to the open it was made in: a menu reopened
   *  mid-close starts a new one rather than inheriting the last pick. */
  session: RefObject<number>
  onOpenChange: (open: boolean) => void
}

export function useNewTabTrigger(setOpen: (open: boolean) => void): NewTabTrigger {
  const ref = useRef<HTMLButtonElement>(null)
  const session = useRef(0)
  const onOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        session.current += 1
      }
      setOpen(open)
    },
    [setOpen]
  )
  return useMemo(() => ({ ref, session, onOpenChange }), [onOpenChange])
}

/**
 * The "+" button to hand focus back to after a pick that opens nothing yet, or null when it no
 * longer owns focus: a newer open of its menu, the button gone or hidden (another workspace, or
 * the strip hid it), or focus already taken by something newer than the surface closing now
 * (`menu`: a dialog the pick opened; `dialog`: anything outside the closing dialog).
 */
export function newTabTriggerToFocus(
  trigger: NewTabTrigger,
  pickSession: number,
  closing: 'menu' | 'dialog'
): HTMLButtonElement | null {
  const button = trigger.ref.current
  if (pickSession !== trigger.session.current || !button?.isConnected || !isShown(button)) {
    return null
  }
  const doc = button.ownerDocument
  const active = doc.activeElement
  const closingSurface =
    closing === 'menu' ? '[role="menu"]' : '[role="dialog"],[role="alertdialog"]'
  const free =
    !active || active === doc.body || active === button || active.closest(closingSurface) !== null
  return free ? button : null
}

function isShown(element: HTMLElement): boolean {
  return typeof element.checkVisibility === 'function' ? element.checkVisibility() : true
}
