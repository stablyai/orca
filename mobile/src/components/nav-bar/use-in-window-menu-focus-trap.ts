import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

// Tabbable rows inside an in-window web menu; disabled or unrendered rows are skipped.
function menuTabbables(container: HTMLElement): HTMLElement[] {
  const selector =
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length > 0
  )
}

/** Keeps web keyboard Tab/Escape inside an in-window menu without stealing touch focus from inputs. */
export function useInWindowMenuFocusTrap(
  active: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void
) {
  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])
  useEffect(() => {
    if (!active || typeof document === 'undefined' || typeof HTMLElement === 'undefined') {
      return
    }
    let previousFocus: HTMLElement | null = null
    let movedFocus = false
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const container = containerRef.current
      if (!container) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (event.key !== 'Tab') {
        return
      }
      const items = menuTabbables(container)
      if (items.length === 0) {
        return
      }
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (!focused || !container.contains(focused)) {
        if (!previousFocus && focused) {
          previousFocus = focused
        }
        movedFocus = true
        event.preventDefault()
        ;(event.shiftKey ? items.at(-1) : items[0])?.focus({ preventScroll: true })
        return
      }
      const index = items.indexOf(focused)
      if (!event.shiftKey && index === items.length - 1) {
        event.preventDefault()
        items[0]?.focus({ preventScroll: true })
      } else if (event.shiftKey && index <= 0) {
        event.preventDefault()
        items.at(-1)?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('keyup', onKeyUp, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keyup', onKeyUp, true)
      document.removeEventListener('keydown', onKeyDown, true)
      const activeEl = document.activeElement
      const stillInsideOrLost =
        !activeEl ||
        activeEl === document.body ||
        (containerRef.current?.contains(activeEl) ?? false)
      if (movedFocus && previousFocus?.isConnected && stillInsideOrLost) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [active, containerRef])
}
