import { installBrowserGuestNativeToolKeys } from './browser/element-grab/browser-guest-native-tool-keys'
import { subscribeToMacShortcutLayout } from './keyboard/mac-shortcut-layout-subscription'
import { setMacShortcutLayout } from '#shared/keybindings/mac-shortcut-layout'
import { installBrowserGuestExecution } from './browser/element-grab/browser-guest-execution'
import {
  installDocPreviewLinkInterception,
  PRELOAD_DOC_PREVIEW_LINK_CLICK_CHANNEL
} from './document-preview/doc-preview-link-interception'
import {
  installDocPreviewNetworkBlockReport,
  PRELOAD_DOC_PREVIEW_NETWORK_BLOCKED_CHANNEL
} from './document-preview/doc-preview-network-block-report'
import type { IpcRenderer, WebFrame } from 'electron'
import { installBrowserGuestPinchZoom } from './browser/pinch-zoom/browser-guest-pinch-zoom'
import { installNativeChatVisualGuestTheme } from './native-chat/native-chat-visual-guest-theme'
import { installBrowserGuestEditProtection } from './browser/edit-protection/browser-guest-edit-protection'
import { installBrowserGuestPageVisibilityReport } from './browser/visibility/browser-guest-page-visibility-report'
import { BROWSER_GUEST_PROTECTION_REPORT } from '#shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL } from '#shared/browser/guest-lifecycle/browser-guest-page-visibility'

// Raw require keeps the sandboxed preload standalone in the CJS build.
const electron: {
  ipcRenderer: Pick<IpcRenderer, 'send' | 'sendToHost' | 'sendSync' | 'on' | 'removeListener'>
  webFrame: WebFrame
} = require('electron')
const { ipcRenderer, webFrame } = electron
if (process.isMainFrame) {
  subscribeToMacShortcutLayout(ipcRenderer, setMacShortcutLayout)
  installBrowserGuestPinchZoom(ipcRenderer)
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
    webFrame,
    retireNativePolicy
  )
  installNativeChatVisualGuestTheme(ipcRenderer, webFrame)
  // A preview in a background tab is a webview too; see browser-guest.ts.
  installBrowserGuestPageVisibilityReport((state) =>
    ipcRenderer.send(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, state)
  )

  // Keep the reporter in the isolated world so the document cannot call it through contextBridge.
  installDocPreviewLinkInterception((url, modifiers) => {
    ipcRenderer.send(PRELOAD_DOC_PREVIEW_LINK_CLICK_CHANNEL, url, modifiers)
  })
}
// Embedded frames are part of the page, so their refusals count too.
installDocPreviewNetworkBlockReport((blockedOrigin) => {
  ipcRenderer.send(PRELOAD_DOC_PREVIEW_NETWORK_BLOCKED_CHANNEL, blockedOrigin)
})
installBrowserGuestEditProtection({
  send: (channel, payload) => ipcRenderer.send(channel, payload),
  on: (channel, listener) =>
    ipcRenderer.on(channel, (_event, payload: unknown) => listener(payload)),
  onPageHide: process.isMainFrame
    ? undefined
    : () => ipcRenderer.send(BROWSER_GUEST_PROTECTION_REPORT, { unloaded: true })
})
