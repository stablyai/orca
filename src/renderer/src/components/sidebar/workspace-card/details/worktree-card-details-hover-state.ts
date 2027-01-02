import { useCallback, useEffect, useRef, useState } from 'react'
import { afterHoverRest } from '@/lib/overlay-interaction/hover-prefetch-rest'

type WorktreeCardDetailMenu = 'issue' | 'review' | 'link-actions'

export function useWorktreeCardDetailsHoverControl() {
  const [open, setOpen] = useState(false)
  const [contextMenuOpen, setContextMenuOpenState] = useState(false)
  const contextMenuOpenRef = useRef(false)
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
    if (next && contextMenuOpenRef.current) {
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
  const pointerRestedRef = useRef(false)
  const cancelRestRef = useRef<(() => void) | undefined>(undefined)
  const trackPointer = useCallback((inside: boolean) => {
    cancelRestRef.current?.()
    const setRested = (rested: boolean): void => {
      pointerRestedRef.current = rested
      setPointerRested(rested)
    }
    cancelRestRef.current = inside ? afterHoverRest(() => setRested(true)) : undefined
    if (!inside) {
      setRested(false)
    }
  }, [])
  useEffect(() => () => cancelRestRef.current?.(), [])

  // Cards open at once while sweeping rows, so only one that stays open loads its details.
  const [openRested, setOpenRested] = useState(false)
  useEffect(() => {
    if (!open) {
      return
    }
    const settle = (): void => setOpenRested(true)
    const cancel = pointerRestedRef.current ? settle() : afterHoverRest(settle)
    return () => {
      cancel?.()
      setOpenRested(false)
    }
  }, [open])

  return {
    /** The card has stayed open or is likely about to open, so its details should load. */
    detailsWanted: openRested || Boolean(openMenu) || pointerRested,
    trackPointer,
    hoverOpen: open || Boolean(openMenu),
    contextMenuOpen,
    setContextMenuOpen,
    detailMenuOpen: openMenu !== null,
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
