import { installBrowserGuestNativeToolKeys } from './browser/element-grab/browser-guest-native-tool-keys'
import { installBrowserGuestExecution } from './browser/element-grab/browser-guest-execution'
import type { ContextBridge, IpcRenderer, WebFrame } from 'electron'
import { installBrowserPasswordDetector } from './browser/passwords/browser-password-detector'
import {
  installBrowserWindowCloseGuard,
  PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL
} from './browser/window-controls/browser-window-close-installation'
import { installNativeChatVisualGuestTheme } from './native-chat/native-chat-visual-guest-theme'
import { installBrowserGuestEditProtection } from './browser/edit-protection/browser-guest-edit-protection'
import { installBrowserGuestDarkScrollbar } from './browser/scrollbars/browser-guest-dark-scrollbar'
import { isHeaderRewriteSiteHost } from '../shared/browser/identity/browser-site-hosts'
import { BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL } from '../shared/browser/identity/browser-subframe-unload'
import { installBrowserGuestPageVisibilityReport } from './browser/visibility/browser-guest-page-visibility-report'
import { BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL } from '../shared/browser/guest-lifecycle/browser-guest-page-visibility'
import { installBrowserGuestLinkChordClickReport } from './browser/links/browser-guest-link-chord-click-report'
import { installHistorySwipeWheel } from './history-swipe/history-swipe-wheel'
import { BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from '../shared/browser/guest-lifecycle/browser-guest-link-chord-click'
import { installBrowserGuestNoOpenerNavigationReport } from './browser/links/browser-guest-noopener-navigation-report'
import { BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from '../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import { installBrowserGuestSharedWorkerGuard } from './browser/workers/browser-guest-shared-worker-guard'
import { BROWSER_GUEST_SHARED_WORKER_GUARD_CHANNEL } from '../shared/browser/guest-lifecycle/browser-guest-shared-worker-guard'
import {
  BROWSER_GUEST_NATIVE_THEME_UPDATED,
  BROWSER_TAB_SCROLLBARS_ARGUMENT
} from '../shared/browser/guest-lifecycle/browser-guest-native-theme'

// Raw require keeps the sandboxed preload standalone in the CJS build.
const electron: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'send' | 'sendToHost' | 'sendSync' | 'on'>
  webFrame: WebFrame
} = require('electron')
const { contextBridge, ipcRenderer } = electron
installNativeChatVisualGuestTheme(ipcRenderer, electron.webFrame)

// Subframe window.close() is already inert; preserve the frame's own implementation.
if (process.isMainFrame) {
  const retireNativePolicy = installBrowserGuestNativeToolKeys({
    send: (channel, payload) => ipcRenderer.send(channel, payload),
    on: (channel, listener) =>
      ipcRenderer.on(channel, (_event, payload: unknown) => listener(payload))
  })
  installBrowserGuestExecution(
    {
      send: (channel, payload) => ipcRenderer.send(channel, payload),
      on: (channel, listener) => ipcRenderer.on(channel, (_event, payload) => listener(payload))
    },
    electron.webFrame,
    retireNativePolicy
  )
  if (process.argv.includes(BROWSER_TAB_SCROLLBARS_ARGUMENT)) {
    installBrowserGuestDarkScrollbar(electron.webFrame, (listener) =>
      ipcRenderer.on(BROWSER_GUEST_NATIVE_THEME_UPDATED, listener)
    )
  }
  if (process.platform === 'darwin') {
    installHistorySwipeWheel({
      send: (channel, wheel) => ipcRenderer.send(channel, wheel),
      on: (channel, listener) => ipcRenderer.on(channel, (_event, payload) => listener(payload))
    })
  }
  installBrowserGuestEditProtection({
    send: (channel, payload) => ipcRenderer.send(channel, payload),
    on: (channel, listener) =>
      ipcRenderer.on(channel, (_event, payload: unknown) => listener(payload))
  })
  contextBridge.executeInMainWorld({
    func: installBrowserWindowCloseGuard,
    args: [() => ipcRenderer.sendToHost(PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL)]
  })
}
// Electron reports no frame removal; a site iframe's demand for header rewrites ends with it.
// Only those sites' documents report, so ordinary iframes send main nothing.
if (!process.isMainFrame) {
  window.addEventListener('pagehide', () => {
    if (isHeaderRewriteSiteHost(location.hostname.toLowerCase())) {
      ipcRenderer.send(BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL)
    }
  })
}
// Electron's visibilityState override runs in every frame of the guest.
installBrowserGuestPageVisibilityReport((state) =>
  ipcRenderer.send(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, state)
)
// Every frame's links can open popups, so every frame reports chord clicks and noopener navigations.
installBrowserGuestLinkChordClickReport((click) =>
  ipcRenderer.send(BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, click)
)
installBrowserGuestNoOpenerNavigationReport((report) =>
  ipcRenderer.send(BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL, report)
)
if (window.crossOriginIsolated) {
  let sharedWorkerBlocked = false
  ipcRenderer.on(BROWSER_GUEST_SHARED_WORKER_GUARD_CHANNEL, () => {
    sharedWorkerBlocked = true
  })
  contextBridge.executeInMainWorld({
    func: installBrowserGuestSharedWorkerGuard,
    args: [() => sharedWorkerBlocked]
  })
}

// Why no contextBridge exposure: page script must not be able to call into the detector.
installBrowserPasswordDetector({
  send: (channel, payload) => ipcRenderer.send(channel, payload),
  on: (channel, listener) => {
    ipcRenderer.on(channel, (_event, payload: unknown) => listener(payload))
  }
})
