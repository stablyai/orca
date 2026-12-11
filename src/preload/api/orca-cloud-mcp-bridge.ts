import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const orcaCloudMcpApi = {
  isAvailable: () => ipcRenderer.invoke('orcaCloudMcp:isAvailable'),
  list: () => ipcRenderer.invoke('orcaCloudMcp:list'),
  publish: (localServerId, to) => ipcRenderer.invoke('orcaCloudMcp:publish', localServerId, to),
  update: (id, patch) => ipcRenderer.invoke('orcaCloudMcp:update', id, patch),
  remove: (id) => ipcRenderer.invoke('orcaCloudMcp:remove', id)
} satisfies PreloadApi['orcaCloudMcp']
