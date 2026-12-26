const BROWSER_FIND_FOCUS_REQUEST_EVENT = 'orca:browser-find-focus-request'

/** Refocuses an already-mounted find bar for this page; a closed bar takes focus when it mounts. */
export function requestBrowserFindFocus(browserPageId: string): void {
  window.dispatchEvent(
    new CustomEvent<{ browserPageId: string }>(BROWSER_FIND_FOCUS_REQUEST_EVENT, {
      detail: { browserPageId }
    })
  )
}

export function subscribeBrowserFindFocus(browserPageId: string, focus: () => void): () => void {
  const handleFocusRequest = (event: Event): void => {
    if (event instanceof CustomEvent && event.detail?.browserPageId === browserPageId) {
      focus()
    }
  }
  window.addEventListener(BROWSER_FIND_FOCUS_REQUEST_EVENT, handleFocusRequest)
  return () => window.removeEventListener(BROWSER_FIND_FOCUS_REQUEST_EVENT, handleFocusRequest)
}
