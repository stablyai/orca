export function readBrowserGuestId(webview: Electron.WebviewTag): number | null {
  try {
    return webview.getWebContentsId()
  } catch {
    return null
  }
}

/** Main publishes a hosted page's icon, but only its pane reads one the guest alone can load. */
export function reportBrowserGuestReadFavicon(
  browserPageId: string,
  webview: Electron.WebviewTag,
  documentUrl: string,
  faviconUrl: string | null
): void {
  const webContentsId = readBrowserGuestId(webview)
  if (webContentsId !== null) {
    window.api.browser.reportGuestReadFavicon({
      browserPageId,
      webContentsId,
      documentUrl,
      faviconUrl
    })
  }
}
