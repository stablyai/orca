import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const orcaCloudProjectsApi = {
  isAvailable: () => ipcRenderer.invoke('orcaCloudProjects:isAvailable'),
  multiRepoAvailable: () => ipcRenderer.invoke('orcaCloudProjects:multiRepoAvailable'),
  status: (projectId) => ipcRenderer.invoke('orcaCloudProjects:status', projectId),
  link: (projectId) => ipcRenderer.invoke('orcaCloudProjects:link', projectId),
  unlink: (projectId) => ipcRenderer.invoke('orcaCloudProjects:unlink', projectId),
  sync: (projectId) => ipcRenderer.invoke('orcaCloudProjects:sync', projectId),
  variables: (projectId) => ipcRenderer.invoke('orcaCloudProjects:variables', projectId),
  setVariable: (projectId, name, value, target) =>
    ipcRenderer.invoke('orcaCloudProjects:setVariable', projectId, name, value, target),
  removeVariable: (projectId, name, target) =>
    ipcRenderer.invoke('orcaCloudProjects:removeVariable', projectId, name, target),
  workspaceTarget: (runtimeEnvironmentId, worktreeId) =>
    ipcRenderer.invoke('orcaCloudProjects:workspaceTarget', runtimeEnvironmentId, worktreeId)
} satisfies PreloadApi['orcaCloudProjects']
