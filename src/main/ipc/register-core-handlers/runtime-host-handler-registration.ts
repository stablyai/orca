import { app } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { registerRuntimeEnvironmentHandlers } from '../runtime-environments/runtime-environments'
import { invalidateRuntimeEnvironmentTransport } from '../../runtime/environments/saved-runtime-environments'
import { canCreateWslHostService } from '../wsl/wsl-host-service-availability'

export async function registerRuntimeHostHandlers(
  store: Store,
  readDesktopConnectorAccount: () => string | null,
  hostInitialization?: Promise<void>,
  shouldSkipRemoteLayoutFrame?: (environmentId: string) => boolean
): Promise<void> {
  const tasks: Promise<void>[] = [
    registerRuntimeEnvironmentHandlers(
      store,
      readDesktopConnectorAccount,
      hostInitialization,
      shouldSkipRemoteLayoutFrame
    )
  ]
  if (process.platform === 'win32' || canCreateWslHostService()) {
    tasks.push(
      import('../wsl/wsl-host-handlers').then(({ registerWslHostHandlers }) =>
        registerWslHostHandlers({
          store,
          hostInitialization,
          getUserDataPath: () => app.getPath('userData'),
          invalidateTransport: invalidateRuntimeEnvironmentTransport
        })
      )
    )
  }
  if (process.platform === 'darwin') {
    tasks.push(
      import('../../container-host/container-host-service').then(({ startContainerHosts }) =>
        startContainerHosts()
      ),
      import('../../ephemeral-vm/container-checkouts').then(({ hideContainerCheckouts }) =>
        hideContainerCheckouts()
      )
    )
  }
  await Promise.all(tasks)
}
