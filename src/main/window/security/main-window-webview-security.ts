import type {
  BrowserWindow,
  Event as ElectronEvent,
  WebContents,
  WebContentsConsoleMessageEventParams
} from 'electron'
import { join } from 'node:path'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'
import { registerHostFrameNavigationGuard } from './host-frame-navigation-guard'
import { installPrivilegedWindowNavigationPolicy } from './privileged-window-navigation'
import { hardenPluginFrameGuestPreferences } from './plugin-frame-guest-preferences'
import { installNativeChatVisualGuestTheme } from '../../host/native-chat-visual-guest-theme'
import {
  admitPluginFrameAttach,
  attachPluginFrameGuest,
  isPluginFramePartition
} from '../../plugins/panels/guest-isolation/plugin-frame-guest-registry'
import { whenBrowserHubLoaded } from '../../browser/hub/browser-hub-loader'
import type { BrowserWebviewHostPolicy } from './browser-webview-host-policy'

// Electron's `<webview>` guest-view-manager forwards every guest `console-message` to the host
// window over IPC without a size cap. On Windows, Electron's 4x BigBuffer reallocation in
// ValueSerializer pushes a large UTF-16 message + script sourceId past the 2 GiB shared-memory
// ceiling and aborts the main process (SharedMemoryRegionCreationFailure=size-too-large, #75736).
// Host webview listeners only look for short viewport reports (<= 2,000 chars), so 64K chars keeps
// ordinary error text and stack traces intact while preventing IPC stalls and OOM aborts.
const MAX_WEBVIEW_CONSOLE_TEXT_CHARS = 64 * 1024

const cappedConsoleGuests = new WeakSet<WebContents>()

type ConsoleMessageDetails = ElectronEvent<WebContentsConsoleMessageEventParams>
type ConsoleMessageArgs =
  | [details: ConsoleMessageDetails]
  | [details: ConsoleMessageDetails, level: number, message: string, line: number, sourceId: string]
type ConsoleMessageListener = (...args: ConsoleMessageArgs) => void

function capConsoleString(value: string): string {
  return typeof value === 'string' && value.length > MAX_WEBVIEW_CONSOLE_TEXT_CHARS
    ? ellipsizeCodeUnits(value, MAX_WEBVIEW_CONSOLE_TEXT_CHARS)
    : value
}

function capConsoleDetails(details: ConsoleMessageDetails): ConsoleMessageDetails {
  const cappedMessage = capConsoleString(details.message)
  const cappedSourceId = capConsoleString(details.sourceId)
  if (cappedMessage === details.message && cappedSourceId === details.sourceId) {
    return details
  }
  try {
    if (cappedMessage !== details.message) {
      details.message = cappedMessage
    }
    if (cappedSourceId !== details.sourceId) {
      details.sourceId = cappedSourceId
    }
    return details
  } catch {
    const descriptors: PropertyDescriptorMap = {}
    if (cappedMessage !== details.message) {
      descriptors.message = { value: cappedMessage, enumerable: true, configurable: true }
    }
    if (cappedSourceId !== details.sourceId) {
      descriptors.sourceId = { value: cappedSourceId, enumerable: true, configurable: true }
    }
    return Object.create(details, descriptors)
  }
}

function unwrapOnceListener(rawListener: unknown): {
  isOnce: boolean
  target: ConsoleMessageListener | null
} {
  if (typeof rawListener !== 'function') {
    return { isOnce: false, target: null }
  }
  const isOnce = 'listener' in rawListener && typeof rawListener.listener === 'function'
  const candidate = isOnce ? rawListener.listener : rawListener
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter.rawListeners('console-message') yields listeners registered for 'console-message' (or Node's once wrapper carrying `.listener`).
  return { isOnce, target: candidate as ConsoleMessageListener }
}

/** Wraps Electron's pre-attached `<webview>` console forwarder so oversized page logs cannot blow up host IPC. */
function capWebviewConsoleMessageForwarding(guest: WebContents): void {
  if (guest.isDestroyed() || cappedConsoleGuests.has(guest)) {
    return
  }
  cappedConsoleGuests.add(guest)
  const existingListeners = guest.rawListeners('console-message')
  for (const rawListener of existingListeners) {
    const { isOnce, target } = unwrapOnceListener(rawListener)
    if (!target) {
      continue
    }
    const wrapped = function (this: WebContents, ...args: ConsoleMessageArgs): void {
      const [details] = args
      const nextDetails =
        details && typeof details === 'object' ? capConsoleDetails(details) : details
      // Electron 45's guest-view-manager forwards deprecated positional args
      // (details, level, message, line, sourceId); newer Electron reads details.message / details.sourceId.
      if (args.length === 5) {
        const [, level, message, line, sourceId] = args
        target.call(
          this,
          nextDetails,
          level,
          capConsoleString(message),
          line,
          capConsoleString(sourceId)
        )
        return
      }
      target.call(this, nextDetails)
    }
    // Register the replacement before removing the original so listenerCount never drops to 0.
    if (isOnce) {
      guest.once('console-message', wrapped)
    } else {
      guest.on('console-message', wrapped)
    }
    guest.removeListener('console-message', target)
  }
}

export function installMainWindowWebviewSecurity(mainWindow: BrowserWindow): void {
  const host = mainWindow.webContents
  installNativeChatVisualGuestTheme(mainWindow)
  installPrivilegedWindowNavigationPolicy(host)
  // Why: plugin panels are frames of this renderer; same IP-handling fence as doc preview guests.
  host.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  // Install containment before any plugin/chat srcdoc frame is created.
  registerHostFrameNavigationGuard(host)

  let browserPolicy: BrowserWebviewHostPolicy | null = null
  const stopWaiting = whenBrowserHubLoaded((hub) => {
    if (!host.isDestroyed()) {
      browserPolicy = hub.installBrowserWebviewHostPolicy(mainWindow)
    }
  })
  host.once('destroyed', stopWaiting)

  const pluginFrameGuestPreload = join(
    resolveMainBundleDir(__dirname),
    'plugin-frame-guest-preload.js'
  )
  host.on('will-attach-webview', (event, webPreferences, params) => {
    const partition = typeof webPreferences.partition === 'string' ? webPreferences.partition : ''
    // Plugin partitions are their own rule: never a browser guest, never another plugin's origin.
    if (isPluginFramePartition(partition)) {
      if (!admitPluginFrameAttach(partition, typeof params.src === 'string' ? params.src : '')) {
        event.preventDefault()
        return
      }
      hardenPluginFrameGuestPreferences(webPreferences, pluginFrameGuestPreload, partition)
      delete params.preload
      delete params.allowpopups
      return
    }
    // Browser, document and extension guests attach only after the IPC that minted them loaded the hub.
    if (!browserPolicy) {
      event.preventDefault()
      return
    }
    browserPolicy.willAttach(event, webPreferences, params)
  })

  host.on('did-attach-webview', (_event, guest) => {
    capWebviewConsoleMessageForwarding(guest)
    if (attachPluginFrameGuest(guest, host)) {
      return
    }
    browserPolicy?.didAttach(guest)
  })
}
