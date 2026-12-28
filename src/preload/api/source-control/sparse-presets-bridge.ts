import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PreloadApi } from '../../api-types'

export const sparsePresetsApi = {
  list: (args) => ipcRenderer.invoke('sparsePresets:list', args),

  save: (args) => ipcRenderer.invoke('sparsePresets:save', args),

  remove: (args) => ipcRenderer.invoke('sparsePresets:remove', args),

  onChanged: (callback: (data: { repoId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { repoId: string }) => callback(data)
    return subscribeToIpc('sparsePresets:changed', listener)
  }
} satisfies PreloadApi['sparsePresets']
