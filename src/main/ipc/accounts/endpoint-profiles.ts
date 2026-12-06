import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  addEndpointProfile,
  getEndpointProfilesState,
  removeEndpointProfile,
  selectEndpointProfile,
  testEndpointProfile,
  updateEndpointProfile,
  type EndpointProfileSelectionStore
} from '../../endpoint-profiles/endpoint-profile-commands'

export function registerEndpointProfilesHandlers(
  store: EndpointProfileSelectionStore,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('endpointProfiles:getState', () => getEndpointProfilesState(store))
  ipc.handle('endpointProfiles:add', (_event, input: unknown) => addEndpointProfile(input, store))
  ipc.handle('endpointProfiles:update', (_event, input: unknown) =>
    updateEndpointProfile(input, store)
  )
  ipc.handle('endpointProfiles:remove', (_event, input: unknown) =>
    removeEndpointProfile(input, store)
  )
  ipc.handle('endpointProfiles:select', (_event, input: unknown) =>
    selectEndpointProfile(input, store)
  )
  ipc.handle('endpointProfiles:test', (_event, input: unknown) => testEndpointProfile(input))
}
