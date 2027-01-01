import { readBrowserGuestId } from '@/lib/browser/guest/browser-guest-id'

/** Loads an address. Electron loads twice when `src` is set to what it already is: for the attribute and for
 *  the change it observes. Without a guest, only `src` makes one. */
export function setWebviewAddress(webview: Electron.WebviewTag, url: string): void {
  if (webview.getAttribute('src') === url && readBrowserGuestId(webview) !== null) {
    // Rejects on any failed load; did-fail-load owns error reporting.
    void webview.loadURL(url).catch(() => {})
  } else {
    webview.src = url
  }
}
