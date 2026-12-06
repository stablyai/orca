import { useEffect } from 'react'

// Window-drag chrome turns no-drag while a terminal owns focus, so the OS system menu never opens there.
const TITLEBAR_SURFACE_SELECTOR =
  '.titlebar, .titlebar-left, .right-sidebar-header-drag, [data-terminal-focus-release-surface="true"]'
const INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, [role="button"], [role="tab"], [data-tab-id], [contenteditable="true"]'

export function useTitlebarContextMenu(): void {
  useEffect(() => {
    const onContextMenu = (event: MouseEvent): void => {
      const target = event.target
      if (
        event.defaultPrevented ||
        !(target instanceof Element) ||
        !target.closest(TITLEBAR_SURFACE_SELECTOR) ||
        target.closest(INTERACTIVE_SELECTOR)
      ) {
        return
      }
      event.preventDefault()
      window.api.ui.showTitlebarMenu()
    }
    document.addEventListener('contextmenu', onContextMenu)
    return () => document.removeEventListener('contextmenu', onContextMenu)
  }, [])
}
