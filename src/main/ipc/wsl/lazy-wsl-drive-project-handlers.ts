import { WSL_DRIVE_CALLS } from '#shared/backend/backend-wsl-ipc-channels'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { registerLazyIpcGroup } from '../lazy-ipc-group'
import type { WslMovePorts } from './wsl-move-windows'

export function registerLazyWslDriveProjectHandlers(
  store: Store,
  runtime: OrcaRuntimeService,
  ports: WslMovePorts
): void {
  for (const channel of WSL_DRIVE_CALLS) {
    ports.registrar.removeHandler(channel)
  }
  registerLazyIpcGroup(ports.registrar, WSL_DRIVE_CALLS, async (ipc) => {
    const { registerWslDriveProjectHandlers } = await import('./wsl-drive-project-handlers')
    registerWslDriveProjectHandlers(store, runtime, ipc, ports)
  })
}
