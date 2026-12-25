import { REQUEST_ACTIVE_TERMINAL_PANE_CLOSE_EVENT } from '@/constants/terminal'

/** The mounted pane's side of `requestActiveTerminalPaneClose`. Returns the unsubscribe. */
export function onActiveTerminalPaneCloseRequest(
  tabId: string,
  closeActivePane: () => void
): () => void {
  const onRequest = (event: Event): void => {
    if (event instanceof CustomEvent && isCloseRequestFor(event.detail, tabId)) {
      closeActivePane()
    }
  }
  window.addEventListener(REQUEST_ACTIVE_TERMINAL_PANE_CLOSE_EVENT, onRequest)
  return () => window.removeEventListener(REQUEST_ACTIVE_TERMINAL_PANE_CLOSE_EVENT, onRequest)
}

function isCloseRequestFor(detail: unknown, tabId: string): boolean {
  return (
    typeof detail === 'object' && detail !== null && 'tabId' in detail && detail.tabId === tabId
  )
}
