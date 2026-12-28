import { ipcMain } from 'electron'
import { registerLazyIpcGroup, type IpcHandleRegistrar } from './lazy-ipc-group'

export type { IpcHandleListener, IpcHandleRegistrar } from './lazy-ipc-group'

/**
 * Registers IPC channels immediately while deferring dynamic module import until first invoke.
 * Eliminates startup parse/eval cost for rarely-used subsystems without any removeHandler race window.
 */
export function registerLazyIpcHandleGroup<const Channel extends string>(
  channels: readonly Channel[],
  load: (ipc: IpcHandleRegistrar<Channel>) => Promise<void>,
  registrar: IpcHandleRegistrar = ipcMain
): void {
  registerLazyIpcGroup(registrar, channels, load)
}
