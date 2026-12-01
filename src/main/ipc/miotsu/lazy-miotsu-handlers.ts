import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { MIOTSU_IPC_CHANNELS } from './miotsu-ipc-channels'

export function registerLazyMiotsuHandlers(): void {
  registerLazyIpcHandleGroup(MIOTSU_IPC_CHANNELS, async (ipc) => {
    const { registerMiotsuHandlers } = await import('./miotsu-ipc')
    registerMiotsuHandlers(ipc)
  })
}

export { MIOTSU_IPC_CHANNELS }
