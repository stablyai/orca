import { ORCA_BROWSER_PAGE_GUEST_WEB_PREFERENCES_ATTRIBUTE } from '../../../../../../shared/browser/guest-lifecycle/browser-guest-web-preferences'
import {
  BROWSER_CLIENT_HISTORY_RESTORE_SRC,
  isBlankBrowserUrl
} from '../../../../../../shared/browser/browser-blank-page'
import { recordBrowserGuestFavicons } from '../metadata/browser-guest-reported-favicons'

export function createBrowserClientPageRetainedRoot(document: Document): HTMLDivElement {
  const root = document.createElement('div')
  root.dataset.browserClientPageRetainedRoot = ''
  root.style.display = 'contents'
  document.body.appendChild(root)
  return root
}

/** The fixed host lives outside its pane, so stamp the stable page ID; DOM containment and rekeyed generations cannot identify its row. */
function createBrowserClientPageRetainedHost(
  document: Document,
  browserPageId: string
): HTMLDivElement {
  const host = document.createElement('div')
  host.dataset.browserClientPageId = browserPageId
  host.inert = true
  host.setAttribute('aria-hidden', 'true')
  Object.assign(host.style, {
    position: 'fixed',
    display: 'flex',
    left: '-10000px',
    top: '0',
    width: '1px',
    height: '1px',
    overflow: 'hidden',
    pointerEvents: 'none'
  })
  return host
}

/** Hide host paint and hit testing on blank guests so the New Tab page beneath remains usable. */
export function hideRetainedHostWhileGuestIsBlank(
  host: HTMLDivElement
): (event: Electron.LoadCommitEvent) => void {
  return (event) => {
    if (event.isMainFrame) {
      const blank = isBlankBrowserUrl(event.url)
      host.dataset.browserClientPageBlank = String(blank)
      host.style.visibility = blank ? 'hidden' : ''
    }
  }
}

type BrowserClientPageGuestMessageHandler = (
  browserPageId: string,
  webview: Electron.WebviewTag,
  event: Electron.IpcMessageEvent
) => void

let guestMessageHandler: BrowserClientPageGuestMessageHandler | null = null

// Why injected: this module also runs in a bare Electron fixture that cannot load the app store.
export function registerBrowserClientPageGuestMessageHandler(
  handler: BrowserClientPageGuestMessageHandler | null
): void {
  guestMessageHandler = handler
}

type RetainedElementOptions = {
  createWebview?: () => Electron.WebviewTag
  document: Document
  identity: { browserPageId: string; partition: string }
  /** Main restores this page's history as its first load, so it must not load a blank page. */
  restoresHistory: boolean
}

export function createBrowserClientPageRetainedElements(options: RetainedElementOptions): {
  host: HTMLDivElement
  webview: Electron.WebviewTag
} {
  const host = createBrowserClientPageRetainedHost(options.document, options.identity.browserPageId)
  if (options.restoresHistory) {
    // As after a blank load: hidden until the restored page commits.
    host.dataset.browserClientPageBlank = 'true'
  }
  return { host, webview: createBrowserClientPageWebview(options) }
}

function createBrowserClientPageWebview(options: RetainedElementOptions): Electron.WebviewTag {
  const webview =
    options.createWebview?.() ?? (options.document.createElement('webview') as Electron.WebviewTag)
  webview.setAttribute('partition', options.identity.partition)
  webview.setAttribute('allowpopups', '')
  webview.setAttribute('webpreferences', ORCA_BROWSER_PAGE_GUEST_WEB_PREFERENCES_ATTRIBUTE)
  webview.setAttribute(
    'src',
    options.restoresHistory ? BROWSER_CLIENT_HISTORY_RESTORE_SRC : 'about:blank'
  )
  Object.assign(webview.style, { display: 'flex', width: '100%', height: '100%' })
  recordBrowserGuestFavicons(webview)
  webview.addEventListener('ipc-message', (event) =>
    guestMessageHandler?.(options.identity.browserPageId, webview, event)
  )
  return webview
}

export function readBrowserClientPageAttachedGuestId(webview: Electron.WebviewTag): number | null {
  try {
    const webContentsId = webview.getWebContentsId()
    return Number.isInteger(webContentsId) && webContentsId > 0 ? webContentsId : null
  } catch {
    return null
  }
}

export function hasBrowserClientPageAttachedGuest(webview: Electron.WebviewTag): boolean {
  return readBrowserClientPageAttachedGuestId(webview) !== null
}
