import { app } from 'electron'
import type { RemoteLayoutSnapshotStore } from '../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import type { Store } from '../../persistence/loading-store/store'
import { registerRuntimeEnvironmentHandlers } from '../runtime-environments/runtime-environments'
import { invalidateRuntimeEnvironmentTransport } from '../../runtime/environments/saved-runtime-environments'
import { canCreateWslHostService } from '../wsl/wsl-host-service-availability'

export async function registerRuntimeHostHandlers(
  store: Store,
  readDesktopConnectorAccount: () => string | null,
  hostInitialization?: Promise<void>,
  liveTabFramesOf?: (environmentId: string) => RemoteLayoutSnapshotStore | undefined
): Promise<void> {
  const tasks: Promise<void>[] = [
    registerRuntimeEnvironmentHandlers(
      store,
      readDesktopConnectorAccount,
      hostInitialization,
      liveTabFramesOf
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
  await Promise.all(tasks)
}
