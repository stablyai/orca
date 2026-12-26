import { useEffect, useRef, type RefObject } from 'react'

/** Closes a popover when an embedded page takes focus; the returned ref says that is why it closed. */
export function useDismissOnEmbeddedPageFocus(
  active: boolean,
  setOpen: (open: boolean) => void
): RefObject<boolean> {
  const dismissedByExternalFocusRef = useRef(false)

  // Why: out-of-process <webview> and <iframe> clicks bypass Radix's document pointerdown outside-dismiss.
  useEffect(() => {
    if (!active) {
      return
    }
    dismissedByExternalFocusRef.current = false
    const isEmbeddedPageElement = (target: EventTarget | null): boolean =>
      target instanceof HTMLElement && (target.tagName === 'WEBVIEW' || target.tagName === 'IFRAME')
    const dismiss = (): void => {
      dismissedByExternalFocusRef.current = true
      setOpen(false)
    }
    const handleWindowBlur = (): void => {
      if (isEmbeddedPageElement(document.activeElement)) {
        dismiss()
      }
    }
    const handleFocusIn = (event: FocusEvent): void => {
      if (isEmbeddedPageElement(event.target)) {
        dismiss()
      }
    }
    window.addEventListener('blur', handleWindowBlur)
    document.addEventListener('focusin', handleFocusIn, true)
    return () => {
      window.removeEventListener('blur', handleWindowBlur)
      document.removeEventListener('focusin', handleFocusIn, true)
    }
  }, [active, setOpen])

  return dismissedByExternalFocusRef
}
