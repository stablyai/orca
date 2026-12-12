import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const shortcutApi = {
  status: () => ipcRenderer.invoke('shortcut:status'),
  connect: (args) => ipcRenderer.invoke('shortcut:connect', args),
  disconnect: () => ipcRenderer.invoke('shortcut:disconnect'),
  getStoryPreview: (args) => ipcRenderer.invoke('shortcut:getStoryPreview', args)
} satisfies PreloadApi['shortcut']
