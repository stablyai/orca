import { clientTabFavicon } from '../../../../../../shared/browser/browser-favicon-url'

export type ReportedGuestFavicons = { favicons: string[]; documentUrl: string }

const reportedByGuest = new WeakMap<Electron.WebviewTag, ReportedGuestFavicons>()

/** Electron reports an unchanged icon list only once, so keep it from the guest's creation: no pane may be listening. */
export function recordBrowserGuestFavicons(webview: Electron.WebviewTag): void {
  let documentUrl = ''
  webview.addEventListener('did-navigate', (event) => {
    documentUrl = event.url
  })
  webview.addEventListener('page-favicon-updated', (event) => {
    // An icon whose site is unknown could later be shown on another one.
    if (!/^https?:/i.test(documentUrl)) {
      reportedByGuest.delete(webview)
      return
    }
    // Keep only the icon the tab would use: a page can list any number of long inline ones.
    const favicon = clientTabFavicon(event.favicons, documentUrl)
    const iconUrl = favicon && ('url' in favicon ? favicon.url : favicon.guestReadUrl)
    reportedByGuest.set(webview, { favicons: iconUrl ? [iconUrl] : [], documentUrl })
  })
}

export function reportedBrowserGuestFavicons(
  webview: Electron.WebviewTag
): ReportedGuestFavicons | null {
  return reportedByGuest.get(webview) ?? null
}
