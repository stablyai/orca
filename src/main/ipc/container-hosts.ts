import type { Store } from '../persistence/loading-store/store'
import { createContainerHost } from '../container-host/container-host-service'
import { containerHostsAvailable } from '../container-host/container-tool'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

export function registerContainerHostHandlers(
  store: Store,
  ipc: IpcHandleRegistrar<'containerHosts:available' | 'containerHosts:create'>
): void {
  ipc.handle('containerHosts:available', () => containerHostsAvailable())
  ipc.handle('containerHosts:create', (_event, args: { projectId: string }) =>
    createContainerHost(store, args.projectId)
  )
}
