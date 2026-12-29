import type { Store } from '../persistence/loading-store/store'
import { createContainerHost } from '../container-host/container-host-service'
import { readContainerHostSupport } from '../container-host/container-tool'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

export function registerContainerHostHandlers(
  store: Store,
  ipc: IpcHandleRegistrar<'containerHosts:support' | 'containerHosts:create'>
): void {
  ipc.handle('containerHosts:support', () => readContainerHostSupport())
  ipc.handle('containerHosts:create', (_event, args: { projectId: string }) =>
    createContainerHost(store, args.projectId)
  )
}
