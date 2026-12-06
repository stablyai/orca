import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  addEndpointProfile,
  getEndpointProfilesState,
  removeEndpointProfile,
  testEndpointProfile,
  updateEndpointProfile
} from '../../endpoint-profiles/endpoint-profile-commands'

export function registerEndpointProfilesHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('endpointProfiles:getState', () => getEndpointProfilesState())
  ipc.handle('endpointProfiles:add', (_event, input: unknown) => addEndpointProfile(input))
  ipc.handle('endpointProfiles:update', (_event, input: unknown) => updateEndpointProfile(input))
  ipc.handle('endpointProfiles:remove', (_event, input: unknown) => removeEndpointProfile(input))
  ipc.handle('endpointProfiles:test', (_event, input: unknown) => testEndpointProfile(input))
}
