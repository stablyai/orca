import { useCallback, useRef, useState } from 'react'

type WorktreeCardDetailMenu = 'issue' | 'review' | 'link-actions'

const TABBABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]'

function isTabbable(element: Element): boolean {
  return (
    element instanceof HTMLElement &&
    element.matches(TABBABLE_SELECTOR) &&
    element.tabIndex >= 0 &&
    !element.closest('[hidden], [inert], [aria-hidden="true"]')
  )
}

// Why: hover triggers are often plain rows that ignore focus(); fall back to the row's own
// tab stop (an Activity row's activation button), then to the nearest focusable container.
function focusTargetFor(invoker: HTMLElement): HTMLElement | null {
  if (isTabbable(invoker)) {
    return invoker
  }
  const inner = Array.from(invoker.querySelectorAll(TABBABLE_SELECTOR)).find(isTabbable)
  if (inner instanceof HTMLElement) {
    return inner
  }
  for (let parent = invoker.parentElement; parent; parent = parent.parentElement) {
    if (!isTabbable(parent)) {
      continue
    }
    // A listbox keeps focus and announces its active row, which only selection moves. Returning
    // to it restores the row that was active, so it needs one; selection is never changed here.
    if (parent.getAttribute('role') === 'listbox') {
      const activeId = parent.getAttribute('aria-activedescendant')
      const active = activeId ? parent.ownerDocument.getElementById(activeId) : null
      return active?.getAttribute('role') === 'option' && parent.contains(active) ? parent : null
    }
    return parent
  }
  return null
}

export function useWorktreeCardDetailsHoverControl() {
  const invokerRef = useRef<HTMLAnchorElement | null>(null)
  const registerInvoker = useCallback((invoker: HTMLAnchorElement | null) => {
    invokerRef.current = invoker
  }, [])
  const focusInvoker = useCallback(() => {
    const invoker = invokerRef.current
    if (invoker?.isConnected) {
      focusTargetFor(invoker)?.focus({ preventScroll: true })
    }
  }, [])
  const [open, setOpen] = useState(false)
  const [contextMenuOpen, setContextMenuOpenState] = useState(false)
  const contextMenuOpenRef = useRef(false)
  const [openMenu, setOpenMenuState] = useState<WorktreeCardDetailMenu | null>(null)
  const openMenuRef = useRef<WorktreeCardDetailMenu | null>(null)
  const pendingHoverCloseRef = useRef(false)
  const holdOpenUntilRefocusRef = useRef(false)
  // Counted: one card can hold several reference peeks; details stay shut while any is open.
  const openReferencePeeksRef = useRef(0)
  const [referencePeekOpen, setReferencePeekOpenState] = useState(false)

  const setOpenMenu = useCallback((menu: WorktreeCardDetailMenu | null) => {
    openMenuRef.current = menu
    setOpenMenuState(menu)
  }, [])

  const closeHover = useCallback(() => {
    pendingHoverCloseRef.current = false
    holdOpenUntilRefocusRef.current = false
    setOpenMenu(null)
    setOpen(false)
  }, [setOpenMenu])

  const handleHoverOpenChange = useCallback((next: boolean) => {
    if (next && (contextMenuOpenRef.current || openReferencePeeksRef.current > 0)) {
      return
    }
    // Why: portaled detail menus sit outside HoverCardContent — keep the card
    // mounted until the menu closes so the menu items stay clickable.
    if (openMenuRef.current) {
      pendingHoverCloseRef.current = !next
      return
    }
    // Why: the system browser opened from this card takes focus and the
    // pointer; keep the card for when the user comes back.
    if (!next && holdOpenUntilRefocusRef.current && !document.hasFocus()) {
      return
    }
    pendingHoverCloseRef.current = false
    if (!next) {
      holdOpenUntilRefocusRef.current = false
    }
    setOpen(next)
  }, [])

  const setContextMenuOpen = useCallback(
    (next: boolean) => {
      contextMenuOpenRef.current = next
      setContextMenuOpenState(next)
      if (next) {
        closeHover()
      }
    },
    [closeHover]
  )

  const setDetailMenuOpen = useCallback(
    (menu: WorktreeCardDetailMenu, next: boolean) => {
      if (next) {
        setOpenMenu(menu)
        return
      }
      // Why: another menu may have opened in the same click that dismissed this one.
      if (openMenuRef.current !== menu) {
        return
      }
      setOpenMenu(null)
      if (pendingHoverCloseRef.current) {
        pendingHoverCloseRef.current = false
        // Why: the link-action popover anchors on the card, so leaving the card
        // for the popover is not a request to dismiss it.
        if (menu !== 'link-actions') {
          setOpen(false)
        }
      }
    },
    [setOpenMenu]
  )

  const handleReferencePeekOpenChange = useCallback((next: boolean) => {
    openReferencePeeksRef.current = Math.max(0, openReferencePeeksRef.current + (next ? 1 : -1))
    setReferencePeekOpenState(openReferencePeeksRef.current > 0)
  }, [])

  const holdOpenUntilRefocus = useCallback(() => {
    if (holdOpenUntilRefocusRef.current) {
      return
    }
    holdOpenUntilRefocusRef.current = true
    window.addEventListener(
      'focus',
      () => {
        holdOpenUntilRefocusRef.current = false
      },
      { once: true }
    )
  }, [])

  return {
    registerInvoker,
    getInvoker: () => invokerRef.current,
    focusInvoker,
    hoverOpen: open || Boolean(openMenu),
    contextMenuOpen,
    setContextMenuOpen,
    reviewMenuOpen: openMenu === 'review',
    handleHoverOpenChange,
    handleIssueMenuOpenChange: (next: boolean) => setDetailMenuOpen('issue', next),
    handleReviewMenuOpenChange: (next: boolean) => setDetailMenuOpen('review', next),
    handleLinkActionsOpenChange: (next: boolean) => setDetailMenuOpen('link-actions', next),
    referencePeekOpen,
    handleReferencePeekOpenChange,
    holdOpenUntilRefocus,
    closeHover
  }
}

export type WorktreeCardDetailsHoverControl = ReturnType<typeof useWorktreeCardDetailsHoverControl>
