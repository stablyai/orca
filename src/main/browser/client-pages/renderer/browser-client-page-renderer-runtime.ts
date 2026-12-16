import { ipcMain, webContents, type WebContents } from 'electron'
import { BROWSER_CLIENT_PAGE_RENDERER_REPLY_CHANNEL } from '../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import { registerRendererDocumentNavigation } from '../../../window/security/renderer-document-navigation'
import { browserRouteWebContentsRegistry } from '../../routing/sessions/browser-route-session-runtime'
import type { BrowserClientPageRenderer } from './browser-client-page-renderer-contract'
import { BrowserClientPageRendererBridgeRegistry } from './browser-client-page-renderer-bridge'
import type { BrowserClientPageRendererEndpoint } from './browser-client-page-renderer-reply-admission'

let rendererBridges: BrowserClientPageRendererBridgeRegistry | null = null
const rendererWaiters = new Set<() => void>()
const earlyAttachHooks = new WeakMap<WebContents, () => void>()

export function attachBrowserClientPageRenderer(
  renderer: BrowserClientPageRendererEndpoint,
  options?: { primary?: boolean; ifUnattached?: boolean }
): void {
  getRendererBridges().attachRenderer(renderer, options)
  const waiters = [...rendererWaiters]
  rendererWaiters.clear()
  waiters.forEach((waiter) => waiter())
}
/** Attaches a registered window early when its React bundle wakes a page before did-finish-load. */
export function ensureBrowserClientPageRendererAttached(rendererWebContents: WebContents): void {
  earlyAttachHooks.get(rendererWebContents)?.()
}
/** Runs `listener` once a renderer can mount pages: now, or when the next one attaches. */
export function whenBrowserClientPageRendererAvailable(listener: () => void): void {
  if (getRendererBridges().hasCurrentRenderer()) {
    listener()
  } else {
    rendererWaiters.add(listener)
  }
}
export function retireBrowserClientPageRenderer(
  renderer: BrowserClientPageRendererEndpoint
): boolean {
  return rendererBridges?.retireRenderer(renderer) ?? false
}
export function selectBrowserClientPageRenderer(
  rendererWebContentsId?: number
): BrowserClientPageRenderer {
  return getRendererBridges().selectRenderer(rendererWebContentsId)
}
export function readBrowserClientGuestUrl(webContentsId: number): string | undefined {
  const guest = webContents.fromId(webContentsId)
  return guest && !guest.isDestroyed() ? guest.getURL() : undefined
}
/** Registers a full window (main or secondary) so client-hosted browser pages can mount there. */
export function installBrowserClientPageRendererLifecycle(
  wc: WebContents,
  options: { primary: boolean }
): void {
  const rendererId = wc.id
  const { primary } = options
  let gone = false
  let navigating = false
  let attached = false
  const attach = (ifUnattached: boolean): void => {
    if (!gone && !navigating && !wc.isDestroyed() && !(ifUnattached && attached)) {
      try {
        attachBrowserClientPageRenderer(wc, { primary, ifUnattached })
        attached = true
      } catch {
        // Ignore teardown or disposed-registry races during window close.
      }
    }
  }
  const retire = (markGone: boolean): void => {
    gone = gone || markGone
    navigating = attached = false
    retireBrowserClientPageRenderer(wc)
    browserRouteWebContentsRegistry.retireRenderer(rendererId)
  }
  earlyAttachHooks.set(wc, () => attach(true))
  registerRendererDocumentNavigation(wc, () => {
    const frame = wc.mainFrame
    navigating = true
    attached = false
    retireBrowserClientPageRenderer(wc)
    return () => {
      navigating = false
      if (!gone && !wc.isDestroyed() && wc.mainFrame === frame) {
        attach(false)
      }
    }
  })
  wc.on('did-frame-navigate', (_e, _u, _c, _s, isMain) => {
    if (isMain) {
      gone = navigating = attached = false
    }
  })
  wc.on('did-finish-load', () => {
    gone = navigating = false
    if (!attached) {
      attach(false)
    }
  })
  wc.on('render-process-gone', () => retire(true))
  wc.on('destroyed', () => (earlyAttachHooks.delete(wc), retire(false)))
}
function getRendererBridges(): BrowserClientPageRendererBridgeRegistry {
  rendererBridges ??= new BrowserClientPageRendererBridgeRegistry({
    transport: {
      onReply: (listener) => ipcMain.on(BROWSER_CLIENT_PAGE_RENDERER_REPLY_CHANNEL, listener),
      offReply: (listener) =>
        ipcMain.removeListener(BROWSER_CLIENT_PAGE_RENDERER_REPLY_CHANNEL, listener)
    }
  })
  return rendererBridges
}
