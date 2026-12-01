import { ipcRenderer } from 'electron'
import type { BrowserPopoutApi } from './browser-page-popout-api'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

export const browserPopoutApi = {
  open: (pageId) => ipcRenderer.invoke('browserPopout:open', pageId),
  close: (pageId) => ipcRenderer.invoke('browserPopout:close', pageId),
  prepareHandoff: (pageId) => ipcRenderer.invoke('browserPopout:prepareHandoff', pageId),
  publishState: (snapshot) => ipcRenderer.invoke('browserPopout:publishState', snapshot),
  onStateRequested: (callback) => subscribe('browserPopout:stateRequested', callback),
  onIntent: (callback) => subscribe('browserPopout:intent', callback),
  onOpenChanged: (callback) => subscribe('browserPopout:openChanged', callback),
  requestState: () => ipcRenderer.invoke('browserPopout:requestState'),
  onState: (callback) => subscribe('browserPopout:state', callback),
  sendIntent: (intent) => ipcRenderer.invoke('browserPopout:sendIntent', intent)
} satisfies BrowserPopoutApi
