import type { Store } from '../persistence/loading-store/store'
import { createContainerHost } from '../ephemeral-vm/container-workspace-host'
import { readContainerHostSupport } from '../container-host/container-tool'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

export function registerContainerHostHandlers(
  store: Store,
  ipc: IpcHandleRegistrar<'containerHosts:support' | 'containerHosts:create'>
): void {
  ipc.handle('containerHosts:support', () => readContainerHostSupport())
  ipc.handle('containerHosts:create', (_event, args: { repoId: string; workspaceName: string }) =>
    createContainerHost(store, args)
  )
}
