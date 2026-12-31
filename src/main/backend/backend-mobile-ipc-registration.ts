import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { BACKEND_MOBILE_IPC_INVOKE_CHANNELS } from '#shared/backend/backend-mobile-ipc-channels'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-group'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { registerLazyBackendIpcGroup, resolveBackendSenderWindow } from './backend-core-ipc-host'

export function registerBackendMobileIpcHandlers(
  registrar: IpcHandleRegistrar,
  rpc: OrcaRuntimeRpcServer
): void {
  registerLazyBackendIpcGroup(registrar, BACKEND_MOBILE_IPC_INVOKE_CHANNELS, async (ipc) => {
    const { registerMobileHandlers } = await import('../ipc/mobile')
    registerMobileHandlers(
      rpc,
      {
        platform: process.platform,
        isPackaged: getAppEnvironment().isPackaged(),
        executablePath: process.execPath,
        systemRoot: process.env.SystemRoot
      },
      (sender) => resolveBackendSenderWindow(sender) !== null,
      ipc
    )
  })
}
