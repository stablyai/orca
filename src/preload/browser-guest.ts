import { installBrowserGuestNativeToolKeys } from './browser/element-grab/browser-guest-native-tool-keys'
import { subscribeToMacShortcutLayout } from './keyboard/mac-shortcut-layout-subscription'
import { setMacShortcutLayout } from '#shared/keybindings/mac-shortcut-layout'
import { installBrowserGuestExecution } from './browser/element-grab/browser-guest-execution'
import type { ContextBridge, IpcRenderer, WebFrame } from 'electron'
import { installBrowserPasswordDetector } from './browser/passwords/browser-password-detector'
import { BROWSER_GUEST_WINDOW_CLOSE_CHANNEL } from '#shared/browser/guest-lifecycle/browser-guest-window-close'
import { installBrowserWindowCloseGuard } from './browser/window-controls/browser-window-close-installation'
import { installNativeChatVisualGuestTheme } from './native-chat/native-chat-visual-guest-theme'
import { installBrowserGuestEditProtection } from './browser/edit-protection/browser-guest-edit-protection'
import { installBrowserGuestDarkScrollbar } from './browser/scrollbars/browser-guest-dark-scrollbar'
import { isHeaderRewriteSiteHost } from '#shared/browser/identity/browser-site-hosts'
import {
  BROWSER_GUEST_COMPOSITION_CHANNEL,
  BROWSER_GUEST_COPY_CHANNEL
} from '#shared/browser/guest-lifecycle/browser-guest-events'
import { BROWSER_GUEST_PROTECTION_REPORT } from '#shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL } from '#shared/browser/identity/browser-subframe-unload'
import { installBrowserGuestPageVisibilityReport } from './browser/visibility/browser-guest-page-visibility-report'
import { BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL } from '#shared/browser/guest-lifecycle/browser-guest-page-visibility'
import { installBrowserGuestLinkChordClickReport } from './browser/links/browser-guest-link-chord-click-report'
import { installBrowserGuestPinchZoom } from './browser/pinch-zoom/browser-guest-pinch-zoom'
import { installHistorySwipeWheel } from './history-swipe/history-swipe-wheel'
import { BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from '#shared/browser/guest-lifecycle/browser-guest-link-chord-click'
import { installBrowserGuestNoOpenerNavigationReport } from './browser/links/browser-guest-noopener-navigation-report'
import { BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from '#shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import {
  BROWSER_GUEST_NATIVE_THEME_UPDATED,
  BROWSER_TAB_SCROLLBARS_ARGUMENT
} from '#shared/browser/guest-lifecycle/browser-guest-native-theme'

// Raw require keeps the sandboxed preload standalone in the CJS build.
const electron: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'send' | 'sendToHost' | 'sendSync' | 'on' | 'removeListener'>
  webFrame: WebFrame
} = require('electron')
const { contextBridge, ipcRenderer } = electron
installNativeChatVisualGuestTheme(ipcRenderer, electron.webFrame)

if (location.origin === 'https://github.com') {
  // Remove once electron/electron#56405 (size container in content-visibility: auto crashes) is fixed; slot keeps closed <details> closed.
  electron.webFrame.insertCSS(
    '*:not([hidden], slot), *::before, *::after { content-visibility: visible !important; }',
    { cssOrigin: 'user' }
  )
}

// Subframe window.close() is already inert; preserve the frame's own implementation.
if (process.isMainFrame) {
  subscribeToMacShortcutLayout(ipcRenderer, setMacShortcutLayout)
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
  installBrowserGuestPinchZoom(ipcRenderer)
  contextBridge.executeInMainWorld({
    func: installBrowserWindowCloseGuard,
    args: [() => ipcRenderer.sendToHost(BROWSER_GUEST_WINDOW_CLOSE_CHANNEL)]
  })
}
// Guest events never reach the embedder. Signal the copy without exposing any clipboard data.
function onGuestCopy(event: ClipboardEvent): void {
  if (event.isTrusted) {
    ipcRenderer.sendToHost(BROWSER_GUEST_COPY_CHANNEL)
  }
}
window.addEventListener('copy', onGuestCopy, true)
window.addEventListener('cut', onGuestCopy, true)

// The embedder must refuse agent input that would end text the user is composing in here.
let composing = false
function reportComposition(next: boolean): void {
  if (next !== composing) {
    composing = next
    ipcRenderer.sendToHost(BROWSER_GUEST_COMPOSITION_CHANNEL, next)
  }
}
function onCompositionOpen(event: CompositionEvent): void {
  if (event.isTrusted && (event.type === 'compositionstart' || event.data !== '')) {
    reportComposition(true)
  }
}
function onCompositionClose(event: Event): void {
  // Chromium can send an untrusted compositionend; page script must not fake the others.
  if (
    event.type === 'compositionend' ||
    (event.isTrusted && !('isComposing' in event && event.isComposing))
  ) {
    reportComposition(false)
  }
}
function watchComposition(): void {
  window.addEventListener('compositionstart', onCompositionOpen, true)
  window.addEventListener('compositionupdate', onCompositionOpen, true)
  // A page that rewrites the field ends the composition without compositionend; the next key's isComposing shows it.
  for (const type of ['compositionend', 'input', 'keyup', 'blur']) {
    window.addEventListener(type, onCompositionClose, true)
  }
}
watchComposition()
ipcRenderer.on(BROWSER_GUEST_COMPOSITION_CHANNEL, () =>
  ipcRenderer.sendToHost(BROWSER_GUEST_COMPOSITION_CHANNEL, composing, true)
)

// Every frame runs isolated-world boolean-only edit/PiP/PDF reporting so clean iframe pages can be discarded without leaking cross-origin data.
installBrowserGuestEditProtection({
  send: (channel, payload) => ipcRenderer.send(channel, payload),
  on: (channel, listener) =>
    ipcRenderer.on(channel, (_event, payload: unknown) => listener(payload)),
  onPageHide: !process.isMainFrame
    ? () => {
        if (isHeaderRewriteSiteHost(location.hostname.toLowerCase())) {
          ipcRenderer.send(BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL)
        }
        ipcRenderer.send(BROWSER_GUEST_PROTECTION_REPORT, { unloaded: true })
      }
    : undefined,
  onListenersLost: () => {
    reportComposition(false)
    watchComposition()
  }
})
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

// Why no contextBridge exposure: page script must not be able to call into the detector.
installBrowserPasswordDetector({
  send: (channel, payload) => ipcRenderer.send(channel, payload),
  on: (channel, listener) => {
    ipcRenderer.on(channel, (_event, payload: unknown) => listener(payload))
  }
})
