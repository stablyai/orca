import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const vastApi = {
  hasKey: () => ipcRenderer.invoke('vast:hasKey'),
  saveKey: (args) => ipcRenderer.invoke('vast:saveKey', args),
  clearKey: () => ipcRenderer.invoke('vast:clearKey'),
  listInstances: () => ipcRenderer.invoke('vast:listInstances')
} satisfies PreloadApi['vast']
