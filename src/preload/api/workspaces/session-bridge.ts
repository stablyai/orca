import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import {
  invokeProfileSessionWrite,
  rendererProfileSessionOwner
} from '../../renderer/profile-session-writes'

export const sessionApi = {
  getProfileOwner: () => rendererProfileSessionOwner,
  get: (hostId) => ipcRenderer.invoke('session:get', hostId),
  listHostIds: () => ipcRenderer.invoke('session:list-host-ids'),
  set: (args, hostId, options) => invokeProfileSessionWrite('session:set', args, hostId, options),
  patch: (args, hostId) => invokeProfileSessionWrite('session:patch', args, hostId),
  patchEntries: (args, hostId, relays) =>
    invokeProfileSessionWrite('session:patch-entries', args, hostId, relays),
  desktopRelaysVersion: () => ipcRenderer.invoke('session:desktop-relays-version'),
  applyDesktopRelays: (args) => invokeProfileSessionWrite('session:apply-desktop-relays', args),
  closeTerminalSurface: (args) => invokeProfileSessionWrite('session:close-terminal-surface', args),
  flush: () => ipcRenderer.invoke('session:flush'),
  readTerminalScrollback: (args) => ipcRenderer.invoke('session:read-terminal-scrollback', args)
} satisfies PreloadApi['session']
