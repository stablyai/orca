import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PreloadApi } from '../../api-types'

export const browserGuestDiscardApi = {
  reportGuestVisibility: (report) => ipcRenderer.send('browser:reportGuestVisibility', report),
  reportGuestReadFavicon: (report) => ipcRenderer.send('browser:reportGuestReadFavicon', report),
  refuseGuestIdleDiscard: (request) => ipcRenderer.send('browser:refuseGuestIdleDiscard', request),
  onGuestIdleDiscardDue: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: Parameters<typeof callback>[0]
    ): void => callback(request)
    return subscribeToIpc('browser:guest-idle-discard-due', listener)
  },
  preparePageAttach: (args) => ipcRenderer.invoke('browser:preparePageAttach', args),
  waitForPageRestore: (marker) => ipcRenderer.invoke('browser:waitForPageRestore', marker),
  onPageAttachFailed: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)
    return subscribeToIpc('browser:attach-failed', listener)
  },
  reserveGuestDiscard: (args) => ipcRenderer.invoke('browser:reserveGuestDiscard', args),
  acknowledgeGuestRemoval: (args) => ipcRenderer.invoke('browser:acknowledgeGuestRemoval', args),
  wakeClientPage: (args) => ipcRenderer.invoke('browser:wakeClientPage', args),
  getGuestDiscardProtection: (args) =>
    ipcRenderer.invoke('browser:getGuestDiscardProtection', args),
  onGuestDiscardProtectionChanged: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)
    return subscribeToIpc('browser:guest-discard-protection-changed', listener)
  },
  onLoadStall: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)
    return subscribeToIpc('browser:load-stall', listener)
  }
} satisfies Partial<PreloadApi['browser']>
