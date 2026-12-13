import type { ContextBridge, IpcRenderer, WebFrame } from 'electron'
import { installBrowserGuestEditProtection } from './browser/edit-protection/browser-guest-edit-protection'
import { installBrowserGuestExecution } from './browser/element-grab/browser-guest-execution'
import { installStreamedBrowserClipboard } from './browser/browser-streamed-clipboard'

// Serve pages run in offscreen windows with no <webview> host, so they take only the guest
// preload's edit observer and the grab execution lane (streamed viewers pick through it); its close
// guard, sync theme read and native tool keys need a desktop embedder.
const {
  contextBridge,
  ipcRenderer,
  webFrame
}: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'send' | 'on' | 'sendSync'>
  webFrame: WebFrame
} = require('electron')
if (process.isMainFrame) {
  installBrowserGuestExecution(
    {
      send: (channel, payload) => ipcRenderer.send(channel, payload),
      on: (channel, listener) => ipcRenderer.on(channel, (_event, payload) => listener(payload))
    },
    webFrame
  )
  installBrowserGuestEditProtection({
    send: (channel, payload) => ipcRenderer.send(channel, payload),
    on: (channel, listener) =>
      ipcRenderer.on(channel, (_event, payload: unknown) => listener(payload))
  })
  installStreamedBrowserClipboard(contextBridge, ipcRenderer)
}
