import { useRef } from 'react'

/** Keeps the card while its menu is open: the menu is portaled, so the pointer leaves the card to reach it. */
export function useLinkPeekMenuHold(
  inUse: () => boolean | undefined,
  close: () => void
): {
  onMenuOpenChange: (open: boolean) => void
  /** Whether the menu keeps the card from closing now; the close is then settled as the menu closes. */
  holdsClose: () => boolean
  release: () => void
} {
  const menuOpen = useRef(false)
  const closeHeld = useRef(false)
  const release = (): void => {
    menuOpen.current = false
    closeHeld.current = false
  }
  return {
    onMenuOpenChange: (open) => {
      menuOpen.current = open
      if (open || !closeHeld.current) {
        return
      }
      closeHeld.current = false
      // After the menu hands focus back. Radix won't ask to close again unless the pointer returns.
      requestAnimationFrame(() => {
        if (!inUse()) {
          release()
          close()
        }
      })
    },
    holdsClose: () => {
      if (menuOpen.current) {
        closeHeld.current = true
      }
      return menuOpen.current
    },
    release
  }
}
