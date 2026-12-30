import { useAppStore } from '@/store'

/** Hands the keyboard back after a menu closes, unless the chosen action took it by the next frame. */
export function focusAfterMenuClose(event: Event, getTarget?: () => HTMLElement | null): void {
  const menu = event.target
  event.preventDefault()
  requestAnimationFrame(() => {
    const editorOpener = useAppStore.getState().pendingEditorFocusRequest?.focusedAtOpen?.deref()
    // A file opened from this menu is still loading, and takes the keyboard only if nothing else has it.
    if (editorOpener && menu instanceof Node && menu.contains(editorOpener)) {
      return
    }
    if (document.activeElement === document.body) {
      getTarget?.()?.focus({ preventScroll: true })
    }
  })
}
