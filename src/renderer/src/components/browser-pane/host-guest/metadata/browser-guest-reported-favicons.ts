import { MAX_GUEST_READ_INLINE_FAVICON_LENGTH } from '../../../../../../shared/browser/browser-favicon-url'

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
    reportedByGuest.set(webview, {
      favicons: event.favicons.filter((url) => url.length <= MAX_GUEST_READ_INLINE_FAVICON_LENGTH),
      documentUrl
    })
  })
}

export function reportedBrowserGuestFavicons(
  webview: Electron.WebviewTag
): ReportedGuestFavicons | null {
  return reportedByGuest.get(webview) ?? null
}
