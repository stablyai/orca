// Imports nothing: the runtime records viewers without loading the browser code that reads them.
const viewedPageIds = new Set<string>()
const listeners = new Set<(browserPageId: string) => void>()

export function noteBrowserPageRemoteViewers(browserPageId: string, viewed: boolean): void {
  if (viewed) {
    viewedPageIds.add(browserPageId)
  } else {
    viewedPageIds.delete(browserPageId)
  }
  for (const listener of listeners) {
    listener(browserPageId)
  }
}

/** Streamed to another device now. */
export function hasBrowserPageRemoteViewers(browserPageId: string): boolean {
  return viewedPageIds.has(browserPageId)
}

export function onBrowserPageRemoteViewersChanged(
  listener: (browserPageId: string) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
