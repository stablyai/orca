import type { BrowserWindow, WebContents } from 'electron'
import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import { installMainWindowPermissions } from './main-window-permissions'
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

// Electron forwards guest console text to the host uncapped; hundreds of MB abort the app on Windows (#75736).
const MAX_WEBVIEW_CONSOLE_TEXT_CHARS = 64 * 1024

function capConsoleText<T>(value: T): T | string {
  return typeof value === 'string'
    ? ellipsizeCodeUnits(value, MAX_WEBVIEW_CONSOLE_TEXT_CHARS)
    : value
}

/** Caps what listeners already on the guest get; Electron attaches its forwarder before `did-attach-webview`. */
function capForwardedConsoleText(guest: WebContents): void {
  const forwarders = guest.rawListeners('console-message')
  if (forwarders.length === 0) {
    return
  }
  guest.removeAllListeners('console-message')
  guest.on('console-message', (details, ...args) => {
    details.message = capConsoleText(details.message)
    details.sourceId = capConsoleText(details.sourceId)
    const capped = [details, ...args.map(capConsoleText)]
    for (const forwarder of forwarders) {
      Reflect.apply(forwarder, guest, capped)
    }
  })
}

export function installMainWindowWebviewSecurity(mainWindow: BrowserWindow): void {
  const host = mainWindow.webContents
  installNativeChatVisualGuestTheme(mainWindow)
  installPrivilegedWindowNavigationPolicy(host)
  // Why: plugin panels are frames of this renderer; same IP-handling fence as doc preview guests.
  host.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  // Install containment before any plugin/chat srcdoc frame is created.
  registerHostFrameNavigationGuard(host)
  // Backend windows skip attachMainWindowServices, which installs the shared session policy.
  if (isDesktopCoreOwnerBackend()) {
    installMainWindowPermissions(host.session)
  }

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
    capForwardedConsoleText(guest)
    if (attachPluginFrameGuest(guest, host)) {
      return
    }
    browserPolicy?.didAttach(guest)
  })
}
