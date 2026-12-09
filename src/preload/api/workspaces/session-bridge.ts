import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const sessionApi = {
  get: (hostId) => ipcRenderer.invoke('session:get', hostId),
  listHostIds: () => ipcRenderer.invoke('session:list-host-ids'),
  set: (args, hostId, options) => ipcRenderer.invoke('session:set', args, hostId, options),
  patch: (args, hostId, view) => ipcRenderer.invoke('session:patch', args, hostId, view),
  patchEntries: (args, hostId, relays, view) =>
    ipcRenderer.invoke('session:patch-entries', args, hostId, relays, view),
  desktopRelaysVersion: () => ipcRenderer.invoke('session:desktop-relays-version'),
  applyDesktopRelays: (args) => ipcRenderer.invoke('session:apply-desktop-relays', args),
  closeTerminalSurface: (args) => ipcRenderer.invoke('session:close-terminal-surface', args),
  flush: () => ipcRenderer.invoke('session:flush'),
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
  savePureClientDesktopOverlay: (environmentId, overlay) =>
    ipcRenderer.invoke('session:save-pure-client-desktop-overlay', environmentId, overlay),
  readTerminalScrollback: (args) => ipcRenderer.invoke('session:read-terminal-scrollback', args)
} satisfies PreloadApi['session']
