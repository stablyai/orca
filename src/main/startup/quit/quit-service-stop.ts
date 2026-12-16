import type { browserManager as BrowserManagerInstance } from '../../browser/guest-lifecycle/manager/browser-manager'

export function clearQuitBrowserWindowHandlers(
  browserManager: typeof BrowserManagerInstance | null
): void {
  browserManager?.setBrowserGuestStateChangedListener(null)
  browserManager?.setWindowPageRowChangedListener(null)
  browserManager?.setOffscreenTabOpener(null)
  browserManager?.setServerPagePopupPresenter(null)
}

export function stopQuitService(name: string, stop: () => void): void {
  try {
    stop()
  } catch (error) {
    console.error(`[quit] Failed to stop ${name}:`, error)
  }
}
