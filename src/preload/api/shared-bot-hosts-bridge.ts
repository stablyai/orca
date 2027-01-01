import { ipcRenderer } from 'electron'
import { subscribeToIpc } from './subscribe-to-ipc'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { PreloadApi } from '../api-types'

export const sharedBotHostsApi = {
  list: () => ipcRenderer.invoke('sharedBotHosts:list'),
  onChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: SharedBotHostsState) =>
      callback(state)
    return subscribeToIpc('sharedBotHosts:changed', listener)
  },
  sendAgain: (args) => ipcRenderer.invoke('sharedBotHosts:sendAgain', args),
  accept: (args) => ipcRenderer.invoke('sharedBotHosts:accept', args),
  decline: (args) => ipcRenderer.invoke('sharedBotHosts:decline', args),
  dialHeldNow: (args) => ipcRenderer.invoke('sharedBotHosts:dialHeldNow', args),
  setSidebarOrder: (args) => ipcRenderer.invoke('sharedBotHosts:setSidebarOrder', args),
  removeEnded: (args) => ipcRenderer.invoke('sharedBotHosts:removeEnded', args)
} satisfies PreloadApi['sharedBotHosts']
