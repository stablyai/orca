import { ipcRenderer } from 'electron'
import type { RemoteDesktopPageState } from '../../../shared/hosted-sandbox/cloud-remote-desktop'
import type { PreloadApi } from '../../api-types'

/** Orca Cloud remote desktop pages in the browser pane. */
export const browserRemoteDesktopApi = {
  onRemoteDesktopState: (callback: (args: RemoteDesktopPageState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: RemoteDesktopPageState) =>
      callback(data)
    ipcRenderer.on('browser:remoteDesktopState', listener)
    return () => ipcRenderer.removeListener('browser:remoteDesktopState', listener)
  },
  onRemoteDesktopRelease: (callback: (args: { browserPageId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { browserPageId: string }) =>
      callback(data)
    ipcRenderer.on('browser:remoteDesktopRelease', listener)
    return () => ipcRenderer.removeListener('browser:remoteDesktopRelease', listener)
  }
} satisfies Partial<PreloadApi['browser']>
