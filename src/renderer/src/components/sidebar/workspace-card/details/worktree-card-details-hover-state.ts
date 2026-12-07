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

// The classic row's own title, a tab stop when rename is enabled; focusing it selects nothing.
const ROW_TITLE_SELECTOR = '[data-worktree-title-inline-rename=""]'

// Why: hover triggers are often plain rows that ignore focus(); fall back to the trigger's own
// tab stop (an Activity row's activation button), then to its row's title, then to the nearest
// focusable container. A listbox is the last of these: it keeps its own active row.
function focusTargetFor(invoker: HTMLElement): HTMLElement | null {
  if (isTabbable(invoker)) {
    return invoker
  }
  const inner = Array.from(invoker.querySelectorAll(TABBABLE_SELECTOR)).find(isTabbable)
  if (inner instanceof HTMLElement) {
    return inner
  }
  // The exact row instance: a pinned and a grouped copy of one workspace are separate options.
  const title = invoker.closest('[role="option"]')?.querySelector(ROW_TITLE_SELECTOR)
  if (title && isTabbable(title) && title instanceof HTMLElement) {
    return title
  }
  for (let parent = invoker.parentElement; parent; parent = parent.parentElement) {
    if (isTabbable(parent)) {
      return parent
    }
  }
  return null
}

/** A closed link chooser returns to its link while that link is still shown, else to the trigger. */
export function restoreLinkActionFocus(
  anchor: EventTarget,
  anchorHref: string | null,
  focusInvoker: () => void
): void {
  if (
    anchor instanceof HTMLElement &&
    anchor.isConnected &&
    anchor.getAttribute('href') === anchorHref
  ) {
    anchor.focus({ preventScroll: true })
  } else {
    focusInvoker()
  }
}

export function useWorktreeCardDetailsHoverControl() {
  const invokerRef = useRef<HTMLAnchorElement | null>(null)
  // Kept after the invoker unmounts, so a removed row returns focus to its own list only.
  const listboxRef = useRef<HTMLElement | null>(null)
  const registerInvoker = useCallback((invoker: HTMLAnchorElement | null) => {
    invokerRef.current = invoker
    if (invoker) {
      listboxRef.current = invoker.closest<HTMLElement>('[role="listbox"]')
    }
  }, [])
  const focusInvoker = useCallback(() => {
    const invoker = invokerRef.current
    const listbox = listboxRef.current
    const target = invoker?.isConnected
      ? focusTargetFor(invoker)
      : listbox?.isConnected
        ? listbox
        : null
    target?.focus({ preventScroll: true })
  }, [])
  // Why: a chooser whose row unmounts never closes, so nothing else hands focus back. Return to
  // that row's own list only while the chooser still holds focus in a focused window.
  const focusListAfterChooserTeardown = useCallback((chooser: Element | null) => {
    const listbox = listboxRef.current
    const doc = chooser?.ownerDocument
    if (
      chooser &&
      doc?.hasFocus() &&
      chooser.contains(doc.activeElement) &&
      listbox?.isConnected &&
      isTabbable(listbox)
    ) {
      listbox.focus({ preventScroll: true })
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
    focusListAfterChooserTeardown,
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
