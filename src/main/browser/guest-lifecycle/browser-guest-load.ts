import { BrowserError } from '../browser-error'
import {
  acquireElectronDebugger,
  type ElectronDebuggerLease
} from '../cdp/debugger/electron-debugger-lease'
import { browserNavigationError } from './browser-navigation-error'

// CDP, not executeJavaScript: Electron holds executeJavaScript until the page stops loading.
async function readDocumentReadyState(guest: Electron.WebContents): Promise<unknown> {
  const debuggerSession = guest.debugger
  if (!debuggerSession || !debuggerSession.isAttached()) {
    return undefined
  }
  try {
    const response = await debuggerSession.sendCommand('Runtime.evaluate', {
      expression: 'document.readyState',
      returnByValue: true
    })
    const result =
      response && typeof response === 'object' && 'result' in response ? response.result : undefined
    return result && typeof result === 'object' && 'value' in result ? result.value : undefined
  } catch {
    return undefined
  }
}

export function waitForBrowserGuestLoad(
  guest: Electron.WebContents,
  start?: () => Promise<void>
): Promise<void> {
  return new Promise((resolve, reject) => {
    let committed = false
    let navigationEpoch = 0
    let lease: ElectronDebuggerLease | null = null
    const finish = (error?: Error): void => {
      if (lease) {
        lease.release()
        lease = null
      }
      clearTimeout(timer)
      guest.off('did-finish-load', loaded)
      guest.off('dom-ready', documentReady)
      guest.off('did-navigate', navigated)
      guest.off('did-start-navigation', started)
      guest.off('did-fail-load', failed)
      guest.off('did-stop-loading', loaded)
      guest.off('destroyed', destroyed)
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }
    const loaded = (): void => finish()
    const started = (
      details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
    ): void => {
      if (details.isMainFrame && !details.isSameDocument) {
        navigationEpoch++
        committed = false
      }
    }
    // DOMContentLoaded is not enough while a new main-frame response is pending: the old document is
    // still the one a probe would read. Only a main-frame commit makes the readable document the new one.
    const documentReady = (): void => {
      if (committed) {
        loaded()
      }
    }
    const navigated = (): void => {
      committed = true
    }
    const destroyed = (): void => finish(new Error('The browser page closed while loading'))
    const failed = (
      _event: Electron.Event,
      code: number,
      description: string,
      url: string,
      main: boolean
    ): void => {
      if (main && code !== -3) {
        finish(
          browserNavigationError(new BrowserError('browser_navigation_failed', description), url)
        )
      }
    }
    const timer = setTimeout(
      () =>
        finish(
          new BrowserError(
            'browser_navigation_failed',
            'The browser page did not finish loading. Try reloading it.'
          )
        ),
      30_000
    )
    guest.on('did-finish-load', loaded)
    guest.on('dom-ready', documentReady)
    guest.on('did-navigate', navigated)
    guest.on('did-start-navigation', started)
    guest.on('did-fail-load', failed)
    guest.once('destroyed', destroyed)
    const waitingForResponse = (): boolean => {
      try {
        return guest.isWaitingForResponse() === true
      } catch {
        return false
      }
    }
    if (start) {
      void start().then(loaded, (error: unknown) => {
        if (error && typeof error === 'object' && 'errno' in error && error.errno === -3) {
          // Aborted: a newer load runs to its stop, while a download or a cancel has already stopped.
          if (guest.isDestroyed() || guest.isLoadingMainFrame()) {
            guest.on('did-stop-loading', loaded)
          } else {
            loaded()
          }
          return
        }
        finish(browserNavigationError(error))
      })
    } else if (guest.isLoadingMainFrame()) {
      // isLoadingMainFrame stays true after did-finish-load until did-stop-loading, later in the same task.
      guest.on('did-stop-loading', loaded)
      if (waitingForResponse()) {
        // The requested navigation has not committed yet; documentReady() runs after its commit.
        return
      }
      // The current main document already committed. Probe through CDP, which does not wait for
      // DOMContentLoaded or for a main-frame image that never finishes.
      committed = true
      const epoch = navigationEpoch
      try {
        lease ??= acquireElectronDebugger(guest)
      } catch {
        return
      }
      void readDocumentReadyState(guest).then((state) => {
        if (
          committed &&
          navigationEpoch === epoch &&
          !waitingForResponse() &&
          (state === 'interactive' || state === 'complete')
        ) {
          loaded()
        }
      })
    } else {
      loaded()
    }
  })
}
