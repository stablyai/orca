import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const orcaCloudMcpApi = {
  isAvailable: () => ipcRenderer.invoke('orcaCloudMcp:isAvailable'),
  list: () => ipcRenderer.invoke('orcaCloudMcp:list'),
  publish: (localServerId, to) => ipcRenderer.invoke('orcaCloudMcp:publish', localServerId, to),
  update: (id, patch) => ipcRenderer.invoke('orcaCloudMcp:update', id, patch),
  remove: (id) => ipcRenderer.invoke('orcaCloudMcp:remove', id),
  signIn: (id, redirectUri) => ipcRenderer.invoke('orcaCloudMcp:signIn', id, redirectUri),
  finishSignIn: (id, flowId, query) =>
    ipcRenderer.invoke('orcaCloudMcp:finishSignIn', id, flowId, query),
  signOut: (id) => ipcRenderer.invoke('orcaCloudMcp:signOut', id)
} satisfies PreloadApi['orcaCloudMcp']
