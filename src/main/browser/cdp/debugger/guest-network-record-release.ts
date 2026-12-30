import { webContents, type WebContents } from 'electron'

type NetworkUse = {
  isClientConnected: () => boolean
  keepsState: boolean
  emulatesConditions: boolean
}

// Everything else on the domain may set state (headers, throttling, cache) that Network.disable resets.
const STATELESS_NETWORK_COMMAND =
  /^Network\.(enable|disable|get\w+|searchInResponseBody|loadNetworkResource|(clear|delete|set)\w*Cookies?|clearBrowserCache|replayXHR)$/
const NETWORK_CONDITIONS_COMMAND = /^Network\.\w*Network(Conditions|State)/

// Per native attachment, not per proxy: a screencast can keep the debugger attached across proxies.
const attachments = new Map<WebContents, NetworkUse>()

/**
 * Chromium keeps a record per request until navigation while Network is on, and the domain outlives
 * the client that enabled it. The first request nobody is listening to turns it off.
 */
export function noteGuestNetworkCommand(
  guest: WebContents,
  method: string,
  isClientConnected: () => boolean
): void {
  if (!method.startsWith('Network.') || guest.isDestroyed() || !guest.debugger.isAttached()) {
    return
  }
  const use = attachments.get(guest) ?? watchAttachment(guest, isClientConnected)
  use.isClientConnected = isClientConnected
  use.keepsState ||= !STATELESS_NETWORK_COMMAND.test(method)
  use.emulatesConditions ||= NETWORK_CONDITIONS_COMMAND.test(method)
}

function watchAttachment(guest: WebContents, isClientConnected: () => boolean): NetworkUse {
  const dbg = guest.debugger
  const use: NetworkUse = { isClientConnected, keepsState: false, emulatesConditions: false }
  const releasing = new Set<string>()
  const onMessage = (_event: unknown, method: string, _params: unknown, sessionId = '') => {
    if (
      method === 'Network.requestWillBeSent' &&
      !use.isClientConnected() &&
      !releasing.has(sessionId) &&
      !use.keepsState &&
      !hasEmulatedConditions()
    ) {
      // Sent synchronously, so it always precedes the Network.enable of a client that connects next.
      const sent = dbg.sendCommand('Network.disable', {}, sessionId || undefined)
      const settle = (): void => void releasing.delete(sessionId)
      releasing.add(sessionId)
      sent.then(settle, settle)
    }
  }
  const onDetach = (): void => {
    attachments.delete(guest)
    dbg.removeListener('message', onMessage)
    dbg.removeListener('detach', onDetach)
  }
  attachments.set(guest, use)
  dbg.on('message', onMessage)
  dbg.on('detach', onDetach)
  return use
}

// Rechecked live on each request, so a page that is still blocking saves scanning every page.
let devToolsBlocker: WeakRef<WebContents> | undefined

/** Network.disable resets navigator.onLine for the whole renderer process, which tabs can share. */
function hasEmulatedConditions(): boolean {
  const lastBlocker = devToolsBlocker?.deref()
  if (lastBlocker && hasDevTools(lastBlocker)) {
    return true
  }
  devToolsBlocker = undefined
  if ([...attachments.values()].some((use) => use.emulatesConditions)) {
    return true
  }
  const blocker = webContents.getAllWebContents().find(hasDevTools)
  devToolsBlocker = blocker && new WeakRef(blocker)
  return blocker !== undefined
}

// isDevToolsOpened() misses DevTools docked in Orca's own view.
function hasDevTools(guest: WebContents): boolean {
  return !guest.isDestroyed() && (guest.isDevToolsOpened() || !!guest.devToolsWebContents)
}
