import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { readFireworksNexusStatus } from '../../fireworks-nexus/nexus-status-probe'

export function registerFireworksNexusStatusHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('fireworksNexus:getStatus', () => readFireworksNexusStatus())
}
