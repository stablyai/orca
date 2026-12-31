import type { ContextBridge, IpcRenderer } from 'electron'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL
} from '#shared/browser/prompts/browser-passkey-request'
import {
  BROWSER_AGENT_LEAD_CHANNEL,
  BROWSER_AGENT_LEAD_QUERY_CHANNEL,
  BROWSER_PRINT_REFUSED_CHANNEL,
  BROWSER_PRINTS_HERE_CHANNEL,
  BROWSER_WINDOW_PROMPT_CHANNEL
} from '#shared/browser/guest-lifecycle/browser-system-dialogs'
import { BROWSER_SHARED_WORKER_POISONED_CHANNEL } from '#shared/browser/guest-lifecycle/browser-guest-shared-worker-guard'
import { installBrowserAppBadgeGuard } from './browser/badging/browser-app-badge-guard'
import { installBrowserPasskeyRequestWatch } from './browser/passkeys/browser-passkey-request-watch'
import { installBrowserPrintGuard } from './browser/printing/browser-print-guard'
import { installBrowserWindowPrompt } from './browser/window-controls/browser-window-prompt-installation'
import { installBrowserGuestSharedWorkerGuard } from './browser/workers/browser-guest-shared-worker-guard'
import { installStreamedBrowserClipboard } from './browser/clipboard/browser-streamed-clipboard'

// A session preload: it runs in every frame of every browser page, popup and serve window.
const electron: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'send' | 'sendSync' | 'on' | 'invoke'>
} = require('electron')
const { contextBridge, ipcRenderer } = electron

// Pushed by main, since print() must decide synchronously. Unknown until main answers, which
// refuses: an agent-led page's script can print before the answer lands.
let agentLed: boolean | null = null
ipcRenderer.on(BROWSER_AGENT_LEAD_CHANNEL, (_event, led: unknown) => {
  agentLed = led === true
})
// A server page has no screen to print on; main sends its print() to the devices streaming it.
let printsHere = false
ipcRenderer.on(BROWSER_PRINTS_HERE_CHANNEL, (_event, here: unknown) => {
  printsHere = here === true
})
ipcRenderer.send(BROWSER_AGENT_LEAD_QUERY_CHANNEL)
// Only Windows hands a passkey request to a system dialog (Windows Hello).
const passkeysOpenSystemDialog = process.platform === 'win32'

const cancel: unknown = contextBridge.executeInMainWorld({
  func: installBrowserPasskeyRequestWatch,
  args: [
    (pending: boolean) => ipcRenderer.send(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, pending),
    () => !(passkeysOpenSystemDialog && agentLed !== false),
    passkeysOpenSystemDialog
  ]
})
ipcRenderer.on(BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL, () => {
  if (typeof cancel === 'function') {
    cancel()
  }
})
contextBridge.executeInMainWorld({
  func: installBrowserPrintGuard,
  args: [
    () => {
      if (agentLed === false && printsHere) {
        return true
      }
      ipcRenderer.send(BROWSER_PRINT_REFUSED_CHANNEL)
      return false
    }
  ]
})
contextBridge.executeInMainWorld({
  func: installBrowserWindowPrompt,
  args: [
    (message: string, defaultText: string): string | null | false =>
      ipcRenderer.sendSync(BROWSER_WINDOW_PROMPT_CHANNEL, message, defaultText)
  ]
})
const swKey = Symbol.for(BROWSER_SHARED_WORKER_POISONED_CHANNEL)
const markSw = () => Object.defineProperty(globalThis, swKey, { configurable: true, value: true })
ipcRenderer.on(BROWSER_SHARED_WORKER_POISONED_CHANNEL, markSw)
contextBridge.executeInMainWorld({
  func: installBrowserGuestSharedWorkerGuard,
  args: [() => Object.getOwnPropertyDescriptor(globalThis, swKey)?.value === true]
})
contextBridge.executeInMainWorld({ func: installBrowserAppBadgeGuard })
installStreamedBrowserClipboard(contextBridge, ipcRenderer)
