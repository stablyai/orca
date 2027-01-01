import {
  hydrateBrowserRemoteViewerPages,
  setRemoteViewersForBrowserPage
} from '@/runtime/browser/ownership/browser-remote-viewer-store'

/** Local guests also render remote workspaces, so their viewer state follows this desktop's IPC. */
export function registerBrowserRemoteViewerIpcBridge(): () => void {
  let disposed = false
  let hydrated = false
  const pending = new Map<string, boolean>()
  const unsubscribe = window.api.runtime.onBrowserRemoteViewersChanged?.((event) => {
    if (!hydrated) {
      pending.set(event.browserPageId, event.hasRemoteViewers)
      if (pending.size > 300) {
        pending.delete(pending.keys().next().value!)
      }
      return
    }
    setRemoteViewersForBrowserPage(event.browserPageId, event.hasRemoteViewers)
  })
  let generation = 0
  const hydrate = (): void => {
    const current = ++generation
    hydrated = false
    pending.clear()
    const settle = (pages: string[]): void => {
      if (disposed || current !== generation) {
        return
      }
      hydrateBrowserRemoteViewerPages(pages)
      for (const [page, viewed] of pending) {
        setRemoteViewersForBrowserPage(page, viewed)
      }
      pending.clear()
      hydrated = true
    }
    void (window.api.runtime.getBrowserRemoteViewerPages?.() ?? Promise.resolve([])).then(
      settle,
      () => settle([])
    )
  }
  const unsubscribeReady = window.api.agentStatus?.onBackendReady?.(hydrate)
  hydrate()
  return () => {
    disposed = true
    pending.clear()
    unsubscribeReady?.()
    unsubscribe?.()
  }
}
