import type { BrowserWindow, WebContents } from 'electron'
import { ELECTRON_FIXTURE_PRIVATE_DISPLAY_ENV } from './electron-fixture-result'

function onPrivateLinuxDisplay(): boolean {
  return process.platform === 'linux' && process.env[ELECTRON_FIXTURE_PRIVATE_DISPLAY_ENV] === '1'
}

/**
 * Lets the fixture window's pages produce frames on Linux without taking focus. Under Xvfb a
 * hidden window's guest stops producing frames once it is throttled, so paint waits time out and
 * pointer moves (dispatched on frames) never reach the page. The product only grabs from a shown
 * window; macOS and Windows keep painting hidden windows, so they stay hidden there. Shown only on
 * the private display the fixture runner made, never on a desktop the user is looking at.
 */
export function letFixtureWindowPaint(window: BrowserWindow): void {
  if (onPrivateLinuxDisplay()) {
    window.showInactive()
  }
}

/**
 * Keeps a `<webview>` guest producing frames across its own navigations on Linux. A cross-process
 * navigation (or a crash reload) gives the guest a new widget; under a loaded Xvfb that widget can
 * come up hidden, and `backgroundThrottling: false` only swallows later hides, so the page made no
 * frame for 13+ s and paint checks failed. Re-applying the setting after each commit shows a
 * hidden widget again (Electron calls WasShown for it). Like letFixtureWindowPaint, Linux only.
 */
export function letFixtureGuestPaint(guest: WebContents): void {
  if (!onPrivateLinuxDisplay()) {
    return
  }
  const keepPainting = (): void => {
    if (!guest.isDestroyed()) {
      // Force a state toggle so Electron propagates WasShown to the new widget.
      guest.setBackgroundThrottling(true)
      guest.setBackgroundThrottling(false)
    }
  }
  guest.on('did-navigate', keepPainting)
  keepPainting()
}
