import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import { subscribeToIpc } from '../subscribe-to-ipc'

export const sessionApi = {
  get: (hostId, options) => ipcRenderer.invoke('session:get', hostId, options),
  listHostIds: () => ipcRenderer.invoke('session:list-host-ids'),
  set: (args, hostId, options) => ipcRenderer.invoke('session:set', args, hostId, options),
  patch: (args, hostId, view) => ipcRenderer.invoke('session:patch', args, hostId, view),
  patchEntries: (args, hostId, view) =>
    ipcRenderer.invoke('session:patch-entries', args, hostId, view),
  editBrowserHistory: (edit) => ipcRenderer.invoke('session:edit-browser-history', edit),
  onBrowserHistoryEdited: (callback) =>
    subscribeToIpc('session:browser-history-edited', (_event, edit) => callback(edit)),
  closeTerminalSurface: (args) => ipcRenderer.invoke('session:close-terminal-surface', args),
  flush: (options) => ipcRenderer.invoke('session:flush', options),
  confirmRehydration: (hostId, workspaceKeys) =>
    ipcRenderer.invoke('session:confirm-rehydration', hostId, workspaceKeys),
  releaseRehydrationBarrier: (hostId) =>
    ipcRenderer.invoke('session:release-rehydration-barrier', hostId),
  setPureClientFrozen: (environmentId, frozen) =>
    ipcRenderer.invoke('session:set-pure-client-frozen', environmentId, frozen),
  onPureClientFrozenChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { environmentId: string; frozen: boolean }
    ) => {
      callback(payload)
    }
    ipcRenderer.on('session:pure-client-frozen-changed', listener)
    return () => {
      ipcRenderer.removeListener('session:pure-client-frozen-changed', listener)
    }
  },
  listPureClientFrozen: () => ipcRenderer.invoke('session:list-pure-client-frozen'),
  beginEdit: (environment, id) => ipcRenderer.invoke('session:begin-edit', environment, id),
  endEdit: (ticket) => ipcRenderer.invoke('session:end-edit', ticket),
  listUnsavedServerFiles: (environmentId) =>
    ipcRenderer.invoke('session:list-unsaved-server-files', environmentId),
  savePureClientDesktopOverlay: (environmentId, overlay) =>
    ipcRenderer.invoke('session:save-pure-client-desktop-overlay', environmentId, overlay),
  forgetRecoveredTexts: (texts) => ipcRenderer.invoke('session:forget-recovered-texts', texts),
  readTerminalScrollback: (args) => ipcRenderer.invoke('session:read-terminal-scrollback', args)
} satisfies PreloadApi['session']
