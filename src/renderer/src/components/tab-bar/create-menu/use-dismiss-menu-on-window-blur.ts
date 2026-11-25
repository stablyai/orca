import { useEffect } from 'react'

/** Closes an open menu when the window loses focus. <webview> clicks are out-of-process, so Radix's
 *  document-pointerdown outside-click check misses them; the window's blur still fires. */
export function useDismissMenuOnWindowBlur(open: boolean, setOpen: (open: boolean) => void): void {
  useEffect(() => {
    if (!open) {
      return
    }
    const dismiss = (): void => setOpen(false)
    window.addEventListener('blur', dismiss)
    return () => window.removeEventListener('blur', dismiss)
  }, [open, setOpen])
}
