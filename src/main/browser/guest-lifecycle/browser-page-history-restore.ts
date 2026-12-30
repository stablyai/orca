import { pages, type Page } from './browser-page-memory-state'

export function observeBrowserPageHistoryRestore(
  pageId: string,
  page: Page,
  guest: Electron.WebContents
): void {
  const snapshot = page.history
  if (snapshot) {
    let outcome: 'pending' | 'committed' | 'failed' = 'pending'
    const dispose = (): void => {
      guest.off('did-start-navigation', started)
      guest.off('did-navigate', committed)
      guest.off('did-fail-load', failed)
      guest.off('dom-ready', ready)
      guest.off('did-finish-load', finished)
      guest.off('did-stop-loading', stopped)
      guest.off('destroyed', dispose)
    }
    const isCurrent = (): boolean => {
      if (pages.get(pageId) === page && page.guest === guest && page.history === snapshot) {
        return true
      }
      dispose()
      return false
    }
    const started = (
      details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
    ): void => {
      if (isCurrent() && details.isMainFrame && !details.isSameDocument) {
        outcome = 'pending'
      }
    }
    const committed = (): void => {
      if (isCurrent() && outcome === 'pending') {
        outcome = 'committed'
      }
    }
    const failed = (
      _event: Electron.Event,
      code: number,
      _description: string,
      _url: string,
      main: boolean
    ): void => {
      if (isCurrent() && main && code !== -3) {
        outcome = 'failed'
      }
    }
    const ready = (): void => {
      if (isCurrent() && outcome === 'committed') {
        page.history = null
        dispose()
      }
    }
    const finished = ready
    const stopped = (): void => {
      if (isCurrent()) {
        outcome = 'pending'
      }
    }
    guest.on('did-start-navigation', started)
    guest.on('did-navigate', committed)
    guest.on('did-fail-load', failed)
    // DOMContentLoaded is the new readiness boundary: a pending subresource must not hold validation.
    guest.on('dom-ready', ready)
    guest.on('did-finish-load', finished)
    guest.on('did-stop-loading', stopped)
    guest.once('destroyed', dispose)
  }
}
