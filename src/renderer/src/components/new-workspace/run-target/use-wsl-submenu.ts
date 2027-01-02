import { useCallback, useRef, useState } from 'react'
import { pointerHeadsFor, useDelayedSubmenuClose } from './use-delayed-submenu-close'

/** How long a pointer may cross other Add host rows on its way into the WSL list. */
const CLOSE_DELAY_MS = 200

/** When Add host's nested WSL list is open: the pointer or the keyboard opens it, and it stays open
 *  while a pointer that left its row is still heading for it. */
export function useWslSubmenu({
  parentOpen,
  available
}: {
  parentOpen: boolean
  available: boolean
}): {
  open: boolean
  openedByKeyboard: boolean
  setOpen: (open: boolean) => void
  openByPointer: () => void
  openByKeyboard: () => void
  keepOpen: () => void
  trackPointer: (event: React.MouseEvent) => void
  onOtherRow: () => void
} {
  // Its own state, not the highlight: crossing the gap to the nested list leaves this list's rows.
  const [openedBy, setOpenedBy] = useState<'pointer' | 'keyboard' | null>(null)
  if (!parentOpen && openedBy !== null) {
    setOpenedBy(null)
  }
  // A pointer heading diagonally for a lower distro crosses SSH and Remote; close only if it stays.
  const close = useCallback(() => setOpenedBy(null), [])
  const { schedule: scheduleClose, cancel: keepOpen } = useDelayedSubmenuClose(
    close,
    CLOSE_DELAY_MS
  )
  // While the pointer keeps closing in on the open list, its close waits (a light safe triangle).
  const lastPointer = useRef<{ x: number; y: number } | null>(null)
  const headingForList = useRef(false)
  return {
    open: parentOpen && available && openedBy !== null,
    openedByKeyboard: openedBy === 'keyboard',
    setOpen: (next) => setOpenedBy(next ? (openedBy ?? 'pointer') : null),
    openByPointer: () => {
      keepOpen()
      setOpenedBy((current) => current ?? 'pointer')
    },
    openByKeyboard: () => {
      keepOpen()
      setOpenedBy('keyboard')
    },
    keepOpen,
    trackPointer: (event) => {
      const to = { x: event.clientX, y: event.clientY }
      const list = document.querySelector('[data-wsl-distro-menu]')?.getBoundingClientRect()
      headingForList.current = Boolean(
        list && lastPointer.current && pointerHeadsFor(list, lastPointer.current, to)
      )
      lastPointer.current = to
    },
    onOtherRow: () => {
      if (headingForList.current) {
        keepOpen()
      }
      scheduleClose()
    }
  }
}
