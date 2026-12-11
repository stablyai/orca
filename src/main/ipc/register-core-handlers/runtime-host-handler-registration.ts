import { app, ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime-environments/catalog/runtime-environment-registry-root'
import { RUNTIME_ENVIRONMENT_HANDLER_CHANNELS } from '../runtime-environments/runtime-environment-handler-channels'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { canCreateWslHostService } from '../wsl/wsl-host-service-availability'

const EMPTY_LIST_CHANNELS_WHEN_UNLOADED = new Set<string>([
  'runtimeEnvironments:getStatusSnapshots',
  'runtimeEnvironments:listRelayedWslHosts',
  'runtimeEnvironments:takeRestoredPortForwardMoves',
  'runtimeEnvironments:listPendingOrcadMigrations'
])

export async function registerRuntimeHostHandlers(
  store: Store,
  readDesktopConnectorAccount: () => string | null,
  hostInitialization?: Promise<void>
): Promise<void> {
  let loadedHandlers: Map<string, IpcHandleListener> | null = null
  let loadingPromise: Promise<Map<string, IpcHandleListener>> | null = null
  let invalidateLoadedTransport: ((environmentId: string) => Promise<void>) | null = null

  const ensureLoaded = (): Promise<Map<string, IpcHandleListener>> => {
    if (loadedHandlers) {
      return Promise.resolve(loadedHandlers)
    }
    loadingPromise ??= (async () => {
      const mod = await import('../runtime-environments/runtime-environments')
      invalidateLoadedTransport = mod.invalidateRuntimeEnvironmentTransport
      const handlers = new Map<string, IpcHandleListener>()
      await mod.registerRuntimeEnvironmentHandlers(
        store,
        readDesktopConnectorAccount,
        hostInitialization,
        {
          handle: (channel, listener) => {
            handlers.set(channel, listener)
          }
        }
      )
      loadedHandlers = handlers
      return handlers
    })().catch((error: unknown) => {
      loadingPromise = null
      throw error
    })
    return loadingPromise
  }

  for (const channel of RUNTIME_ENVIRONMENT_HANDLER_CHANNELS) {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, ...args) => {
      if (!loadedHandlers) {
        if (channel === 'runtimeEnvironments:list') {
          const envs = await listEnvironments(getRuntimeEnvironmentRegistryRoot())
          if (envs.length === 0) {
            return []
          }
        } else if (EMPTY_LIST_CHANNELS_WHEN_UNLOADED.has(channel)) {
          return []
        }
      }
      const handlers = loadedHandlers ?? (await ensureLoaded())
      const fn = handlers.get(channel)
      if (!fn) {
        throw new Error(`No runtime-environment IPC handler registered for ${channel}`)
      }
      return fn(event, ...args)
    })
  }

  const invalidateTransport = async (environmentId: string): Promise<void> => {
    if (!invalidateLoadedTransport) {
      return
    }
    await invalidateLoadedTransport(environmentId)
  }

  const tasks: Promise<void>[] = [
    (async () => {
      await hostInitialization
      const [environments, sshTargets] = await Promise.all([
        listEnvironments(getRuntimeEnvironmentRegistryRoot()),
        Promise.resolve(store.getSshTargets?.() ?? [])
      ])
      if (environments.length > 0 || sshTargets.length > 0) {
        await ensureLoaded()
      }
    })()
  ]

  if (process.platform === 'win32' || canCreateWslHostService()) {
    tasks.push(
      import('../wsl/wsl-host-handlers').then(({ registerWslHostHandlers }) =>
        registerWslHostHandlers({
          store,
          hostInitialization,
          getUserDataPath: () => app.getPath('userData'),
          invalidateTransport
        })
      )
    )
  }
  await Promise.all(tasks)
}
