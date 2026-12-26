import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const computerUsePermissionsApi = {
  getStatus: () => ipcRenderer.invoke('computerUsePermissions:getStatus'),
  openSetup: (args?: { id?: string }) =>
    ipcRenderer.invoke('computerUsePermissions:openSetup', args),
  reset: () => ipcRenderer.invoke('computerUsePermissions:reset'),
  listBatchApprovedApps: () => ipcRenderer.invoke('computerUsePermissions:listBatchApprovedApps'),
  removeBatchApprovedApp: (bundleId: string) =>
    ipcRenderer.invoke('computerUsePermissions:removeBatchApprovedApp', { bundleId })
} satisfies PreloadApi['computerUsePermissions']
