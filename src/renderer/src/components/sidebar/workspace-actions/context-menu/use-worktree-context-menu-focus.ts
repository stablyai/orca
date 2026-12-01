import { useCallback, useRef, type RefObject } from 'react'

export function useWorktreeContextMenuFocus({
  scopeRef,
  pendingParentPickerRef,
  openPendingParentPicker
}: {
  scopeRef: RefObject<HTMLElement | null>
  pendingParentPickerRef: RefObject<unknown>
  openPendingParentPicker: () => void
}) {
  const contextMenuFocusRef = useRef<HTMLElement | null>(null)
  const restoreOnEscape = useRef(false)
  const rememberContextMenuFocus = useCallback((target: HTMLElement) => {
    contextMenuFocusRef.current = target
    restoreOnEscape.current = false
  }, [])
  const handleContextMenuEscape = useCallback(() => {
    restoreOnEscape.current = true
  }, [])
  const handleCloseAutoFocus = useCallback(
    (event: Event) => {
      // The hidden menu trigger can scroll the virtual list after Sleep/Delete.
      event.preventDefault()
      if (pendingParentPickerRef.current) {
        window.setTimeout(openPendingParentPicker, 0)
        return
      }
      if (restoreOnEscape.current) {
        restoreOnEscape.current = false
        contextMenuFocusRef.current?.focus({ preventScroll: true })
        return
      }
      const sidebar = scopeRef.current?.closest('[data-worktree-sidebar]')
      if (!(sidebar instanceof HTMLElement)) {
        return
      }
      const active = sidebar.ownerDocument.activeElement
      // An outside click or a dialog opened by an item already owns focus (#46550).
      if (active && active !== sidebar.ownerDocument.body && !sidebar.contains(active)) {
        return
      }
      sidebar.focus({ preventScroll: true })
    },
    [openPendingParentPicker, pendingParentPickerRef, scopeRef]
  )
  return {
    contextMenuFocusRef,
    rememberContextMenuFocus,
    handleContextMenuEscape,
    handleCloseAutoFocus
  }
}
