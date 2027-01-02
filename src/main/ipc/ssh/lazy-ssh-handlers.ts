import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { SSH_APPLICATION_REQUESTS } from '#shared/backend/backend-ssh-ipc-channels'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  connectionManager,
  registerSshEnsureStarted,
  setCurrentRuntime,
  setPersistedStore
} from '../../ssh/application/ssh-application-context'
import { SshConnectionStore } from '../../ssh/targets/ssh-connection-store'
import {
  getSshTargetRegistryStore,
  setSshTargetRegistryStore
} from '../../ssh/targets/ssh-target-registry'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'

// Channels answered before the SSH connection/port-forward managers load.
const LAZY_READ_ONLY_CHANNELS = new Set<string>([
  'ssh:listTargets',
  'ssh:listRemovedTargetLabels',
  'ssh:getState',
  'ssh:listPortForwards',
  'ssh:listUnrestoredPortForwards',
  'ssh:listDetectedPorts',
  'legacyRelayBridge:listPanes'
])

const LAZY_SSH_CHANNELS = [
  ...SSH_APPLICATION_REQUESTS,
  'ssh:submitCredential',
  'ssh:browseDir',
  'plainSsh:open',
  'legacyRelayBridge:listPanes',
  'legacyRelayBridge:attach',
  'legacyRelayBridge:close'
] as const

let currentGetMainWindow: () => BrowserWindow | null = () => null
let loadedHandlers: Map<string, IpcHandleListener> | null = null
let pendingLoad: Promise<Map<string, IpcHandleListener>> | null = null

function answerLazySshRead(channel: string, sshStore: SshConnectionStore): unknown {
  if (channel === 'ssh:listTargets') {
    return sshStore.listTargets()
  }
  if (channel === 'ssh:listRemovedTargetLabels') {
    return sshStore.listRemovedTargetLabels()
  }
  if (channel === 'ssh:getState') {
    return null
  }
  return []
}

/**
 * Loads the SSH application eagerly when saved SSH targets exist; otherwise serves startup
 * hydration reads and passive `~/.ssh/config` sync via `SshConnectionStore` and defers loading
 * `SshConnectionManager`, `SshPortForwardManager`, and `ssh2` until the first active SSH action.
 */
export async function registerLazyOrEagerSshHandlers(
  store: Store,
  getMainWindow: () => BrowserWindow | null,
  runtime?: OrcaRuntimeService,
  hostInitialization?: Promise<void>
): Promise<void> {
  currentGetMainWindow = getMainWindow
  const getCurrentMainWindow = (): BrowserWindow | null => currentGetMainWindow()
  setPersistedStore(store)
  setCurrentRuntime(runtime)

  const ensureLoaded = (): Promise<Map<string, IpcHandleListener>> => {
    pendingLoad ??= (async () => {
      const handlers = new Map<string, IpcHandleListener>()
      const { registerSshHandlers } = await import('./ssh')
      await registerSshHandlers(store, getCurrentMainWindow, runtime, hostInitialization, {
        handle: (channel, listener) => {
          handlers.set(channel, listener)
        }
      })
      loadedHandlers = handlers
      return handlers
    })().catch((error: unknown) => {
      pendingLoad = null
      throw error
    })
    return pendingLoad
  }

  registerSshEnsureStarted(() => ensureLoaded().then(() => undefined))

  if (
    loadedHandlers !== null ||
    connectionManager !== null ||
    store.parts.sshTargets.getSshTargets().length > 0
  ) {
    loadedHandlers = null
    pendingLoad = null
    const { registerSshHandlers } = await import('./ssh')
    await registerSshHandlers(store, getCurrentMainWindow, runtime, hostInitialization)
    return
  }

  const sshStore = new SshConnectionStore(store)
  setSshTargetRegistryStore(sshStore)

  if (runtime) {
    const { installDesktopBrowserBridge } = await import('../browser/desktop-browser-bridge-wiring')
    installDesktopBrowserBridge({
      userDataPath: getAppEnvironment().getPath('userData'),
      runtime,
      getMainWindow: getCurrentMainWindow,
      getConnectionManager: () => connectionManager
    })
  }

  for (const channel of LAZY_SSH_CHANNELS) {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (loadedHandlers) {
        const listener = loadedHandlers.get(channel)
        if (!listener) {
          throw new Error(`SSH IPC handler was not registered for ${channel}`)
        }
        return listener(event, ...args)
      }
      if (channel === 'ssh:importConfig') {
        const activeStore = getSshTargetRegistryStore() ?? sshStore
        const rawOptions = args[0]
        const options =
          typeof rawOptions === 'object' && rawOptions !== null && 'reAdopt' in rawOptions
            ? { reAdopt: Boolean(rawOptions.reAdopt) }
            : undefined
        const { targets, repoReadoptions } = await activeStore.importFromSshConfig(options)
        // Paired-server links to a saved target need the connection manager, as after a launch with targets.
        if (activeStore.listTargets().length > 0) {
          await ensureLoaded()
        }
        if (repoReadoptions.length > 0) {
          const [{ rotateSshProviderAuthority }, { sshDesktopHost }] = await Promise.all([
            import('../../ssh/connection/authority/ssh-provider-authority'),
            import('../../ssh/application/ssh-desktop-host')
          ])
          for (const targetId of new Set(
            repoReadoptions.flatMap(({ oldTargetId, newTargetId }) => [oldTargetId, newTargetId])
          )) {
            rotateSshProviderAuthority(targetId)
          }
          sshDesktopHost().reposChanged()
        }
        return { targets, repoReadoptions }
      }
      if (LAZY_READ_ONLY_CHANNELS.has(channel)) {
        return answerLazySshRead(channel, getSshTargetRegistryStore() ?? sshStore)
      }
      const handlers = await ensureLoaded()
      const listener = handlers.get(channel)
      if (!listener) {
        throw new Error(`SSH IPC handler was not registered for ${channel}`)
      }
      return listener(event, ...args)
    })
  }
}
