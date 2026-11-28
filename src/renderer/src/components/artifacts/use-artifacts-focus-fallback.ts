import { useEffect } from 'react'

/** Surfaces this page portals outside its own subtree (the detail drawer, confirms, row menus). */
const PORTALED_SURFACES = '[role="dialog"], [role="alertdialog"], [role="menu"]'

/** Returns focus to a stable page control when the focused control is removed and focus falls to body:
 * a deleted row, the last row taking the list with it, the drawer closing after its own delete, or a
 * pill, Clear or Delete button that unmounts on press. Focus the user moved (to another control, or to
 * blank space while the control stays mounted) is never taken back.
 *
 * Why document-level: the drawer and menus portal outside the page, and Chromium dispatches `focusout`
 * from a focused node as it is removed, while it is still connected. */
export function useArtifactsFocusFallback(
  primaryRef: React.RefObject<HTMLElement | null>,
  fallbackId: string
): void {
  useEffect(() => {
    const frames = new Set<number>()
    const onFocusOut = (event: FocusEvent): void => {
      const lost = event.target
      if (event.relatedTarget !== null || !(lost instanceof Element)) {
        return
      }
      // Only focus lost from this page or its portaled drawer, dialog or menus: the sidebar and the
      // rest of the shell stay mounted beside the page and keep their own focus handling.
      const pageRoot = document.getElementById(fallbackId)?.closest('main')
      if (!pageRoot?.contains(lost) && !lost.closest(PORTALED_SURFACES)) {
        return
      }
      // After a frame, so a dialog's own focus return (a timeout on unmount) usually lands first;
      // if it lands later, it simply moves focus on from the fallback.
      const frame = requestAnimationFrame(() => {
        frames.delete(frame)
        const active = document.activeElement
        if (lost.isConnected || (active && active !== document.body)) {
          return
        }
        const primary = primaryRef.current
        const target = primary?.isConnected ? primary : document.getElementById(fallbackId)
        target?.focus({ preventScroll: true })
      })
      frames.add(frame)
    }
    document.addEventListener('focusout', onFocusOut)
    return () => {
      for (const frame of frames) {
        cancelAnimationFrame(frame)
      }
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [primaryRef, fallbackId])
}
