import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const orcaCloudProjectsApi = {
  isAvailable: () => ipcRenderer.invoke('orcaCloudProjects:isAvailable'),
  status: (projectId) => ipcRenderer.invoke('orcaCloudProjects:status', projectId),
  link: (projectId) => ipcRenderer.invoke('orcaCloudProjects:link', projectId),
  unlink: (projectId) => ipcRenderer.invoke('orcaCloudProjects:unlink', projectId),
  sync: (projectId) => ipcRenderer.invoke('orcaCloudProjects:sync', projectId),
  variables: (projectId) => ipcRenderer.invoke('orcaCloudProjects:variables', projectId),
  setVariable: (projectId, name, value) =>
    ipcRenderer.invoke('orcaCloudProjects:setVariable', projectId, name, value),
  removeVariable: (projectId, name) =>
    ipcRenderer.invoke('orcaCloudProjects:removeVariable', projectId, name)
} satisfies PreloadApi['orcaCloudProjects']
