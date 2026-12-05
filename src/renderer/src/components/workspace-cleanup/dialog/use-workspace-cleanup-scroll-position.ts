import { useLayoutEffect } from 'react'

/** The projection unmounts when closed; keep its scroll position with the browse session. */
export function useWorkspaceCleanupScrollPosition(
  open: boolean,
  element: HTMLDivElement | null,
  position: { current: number },
  hasRows: boolean
): void {
  useLayoutEffect(() => {
    if (!open || !element || !hasRows) {
      return
    }
    let restored = false
    const restore = requestAnimationFrame(() => {
      element.scrollTop = position.current
      restored = true
    })
    const save = (): void => {
      if (restored) {
        position.current = element.scrollTop
      }
    }
    element.addEventListener('scroll', save, { passive: true })
    return () => {
      cancelAnimationFrame(restore)
      element.removeEventListener('scroll', save)
    }
  }, [open, element, position, hasRows])
}
