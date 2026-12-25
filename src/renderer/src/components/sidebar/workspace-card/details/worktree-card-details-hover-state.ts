import { useCallback, useEffect, useRef, useState } from 'react'
import { afterHoverRest } from '@/lib/hover-prefetch-rest'

type WorktreeCardDetailMenu = 'issue' | 'review' | 'link-actions'

export function useWorktreeCardDetailsHoverControl() {
  const [open, setOpen] = useState(false)
  const [contextMenuOpen, setContextMenuOpenState] = useState(false)
  const contextMenuOpenRef = useRef(false)
  const [newTabMenuOpen, setNewTabMenuOpenState] = useState(false)
  const newTabMenuOpenRef = useRef(false)
  const [openMenu, setOpenMenuState] = useState<WorktreeCardDetailMenu | null>(null)
  const openMenuRef = useRef<WorktreeCardDetailMenu | null>(null)
  const pendingHoverCloseRef = useRef(false)
  const holdOpenUntilRefocusRef = useRef(false)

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
    if (next && (contextMenuOpenRef.current || newTabMenuOpenRef.current)) {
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

  const setNewTabMenuOpen = useCallback(
    (next: boolean) => {
      newTabMenuOpenRef.current = next
      setNewTabMenuOpenState(next)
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

  const [pointerRested, setPointerRested] = useState(false)
  const cancelRestRef = useRef<(() => void) | undefined>(undefined)
  const trackPointer = useCallback((inside: boolean) => {
    cancelRestRef.current?.()
    cancelRestRef.current = inside ? afterHoverRest(() => setPointerRested(true)) : undefined
    if (!inside) {
      setPointerRested(false)
    }
  }, [])
  useEffect(() => () => cancelRestRef.current?.(), [])

  return {
    /** The card is open or likely about to be, so its details should load. */
    detailsWanted: open || Boolean(openMenu) || pointerRested,
    trackPointer,
    hoverOpen: open || Boolean(openMenu),
    contextMenuOpen,
    setContextMenuOpen,
    newTabMenuOpen,
    setNewTabMenuOpen,
    reviewMenuOpen: openMenu === 'review',
    handleHoverOpenChange,
    handleIssueMenuOpenChange: (next: boolean) => setDetailMenuOpen('issue', next),
    handleReviewMenuOpenChange: (next: boolean) => setDetailMenuOpen('review', next),
    handleLinkActionsOpenChange: (next: boolean) => setDetailMenuOpen('link-actions', next),
    holdOpenUntilRefocus,
    closeHover
  }
}

export type WorktreeCardDetailsHoverControl = ReturnType<typeof useWorktreeCardDetailsHoverControl>
