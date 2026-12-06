import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const endpointProfilesApi = {
  getState: () => ipcRenderer.invoke('endpointProfiles:getState'),
  add: (input) => ipcRenderer.invoke('endpointProfiles:add', input),
  update: (input) => ipcRenderer.invoke('endpointProfiles:update', input),
  remove: (input) => ipcRenderer.invoke('endpointProfiles:remove', input),
  select: (input) => ipcRenderer.invoke('endpointProfiles:select', input),
  test: (input) => ipcRenderer.invoke('endpointProfiles:test', input)
} satisfies PreloadApi['endpointProfiles']
