import type { BackendDocumentSenderLifecycle } from './backend-document-sender-lifecycle'
import {
  BACKEND_SAVED_SERVERS_ENABLED,
  SSH_TERMINAL_OUTPUT
} from '#shared/backend/backend-ssh-ipc-channels'
import { BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL } from '#shared/backend/backend-control-lane'
import { setDesktopAppProcessCheck } from '../browser/network/tunnels/remote-browser-socks-client-owner'
import { hasLiveFullWindowOrFallback } from '../host/full-window-broadcast-port'
import { quitTeardownStartGate } from '../host/quit-teardown-start-gate'
import { retryConnectionsNow } from '../ipc/runtime-environments/connectivity/runtime-environment-retry'
import { registerSshBrowseHandler } from '../ipc/ssh/ssh-browse'
import {
  installSshBridgeBeforeReady,
  registerSshTerminalHandlers
} from '../ipc/ssh/ssh-connect-flow'
import { submitCredential } from '../ipc/ssh/ssh-passphrase'
import { beginSshShutdown } from '../ipc/ssh/ssh-shutdown-drain'
import { setNodeDistMirrorSettingReader } from '../node-runtime/node-dist-mirror-setting'
import { stopOrcadAutomationScheduler } from '../orcad/host-runtime/orcad-automations'
import { installOrcadMigrationSettledServerDrafts } from '../persistence/migrating-orcad-catalog/retained-source/orcad-migration-source-retention'
import {
  invalidateRuntimeEnvironmentTransport,
  startBackendSavedRuntimeEnvironments
} from '../runtime/environments/saved-runtime-environments'
import { retireRemoteRuntimeTransports } from '../runtime/environments/connections/runtime-environment-transport-retirement'
import { setRemovedServerStorageRetirement } from '../runtime/environments/catalog/runtime-environment-removal-cleanup'
import { registerSavedServerCalls } from '../ipc/runtime-environments/connectivity/runtime-environment-connectivity-handlers'
import { resolveBackendSenderWindow } from './backend-core-ipc-host'
import { RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL } from '#shared/remote-runtime/host-catalog/runtime-environment-catalog-channel'
import { onSystemResume } from '../power/system-power-lifecycle'
import { startSshApplication } from '../ssh/application/ssh-application'
import { connectionManager } from '../ssh/application/ssh-application-context'
import { setSshDesktopHost } from '../ssh/application/ssh-desktop-host'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'
import { sendBackendHostPush } from './backend-window-broadcast'

type BackendSshOptions = Pick<
  RegisterBackendIpcRowsOptions,
  'runtime' | 'store' | 'coreIpcHost' | 'hostSend' | 'callHost'
> & {
  pages: BackendDocumentSenderLifecycle
  onLaunchHoldsReady: () => void
  abortSignal: AbortSignal
  awaitAfterProfileSave: (pending: Promise<void>) => void
}

export async function startBackendSsh(options: BackendSshOptions): Promise<void> {
  try {
    await initializeBackendSsh(options)
  } catch (error) {
    if (options.abortSignal.aborted) {
      throw error
    }
    console.warn('[startup] SSH initialization failed:', error)
  }
}

async function initializeBackendSsh(options: BackendSshOptions): Promise<void> {
  const {
    runtime,
    store,
    coreIpcHost: { registrar },
    hostSend,
    callHost,
    abortSignal,
    awaitAfterProfileSave
  } = options
  abortSignal.throwIfAborted()
  const hasDocument = () => hasLiveFullWindowOrFallback(null)
  let stopResume: (() => void) | undefined
  if (process.platform === 'win32') {
    setDesktopAppProcessCheck(
      async (pid) => (await callHost({ op: 'isOwnAppProcess', pid })) === true
    )
    abortSignal.addEventListener('abort', () => setDesktopAppProcessCheck(null), { once: true })
  }
  setNodeDistMirrorSettingReader(() => store.getSettings().nodeDistMirrorUrl)
  installOrcadMigrationSettledServerDrafts(
    runtime.parts.layout.remoteServerLayouts.partitions.overlay
  )
  setSshDesktopHost({
    hasDocument,
    publish(channel, payload) {
      if (!hasDocument()) {
        return false
      }
      if (process.parentPort && SSH_TERMINAL_OUTPUT.some((c) => c === channel)) {
        options.pages.broadcast(channel, [payload])
        return true
      }
      void sendBackendHostPush(hostSend, null, channel, [payload])
      return true
    },
    loadRuntimeTransports: async () => ({
      invalidateRuntimeEnvironmentTransport: BACKEND_SAVED_SERVERS_ENABLED
        ? invalidateRuntimeEnvironmentTransport
        : retireRemoteRuntimeTransports
    }),
    reposChanged: () => runtime.parts.events.notifyReposChanged(),
    onHostResume(listener) {
      const unsubscribe = onSystemResume(listener)
      registrar.on(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL, listener)
      stopResume = () => {
        unsubscribe()
        registrar.removeListener?.(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL, listener)
      }
      return stopResume
    },
    async clearTargetBrowserStorage(targetId) {
      await callHost({ op: 'clearSshBrowserStorage', targetId })
    }
  })
  abortSignal.addEventListener(
    'abort',
    () => {
      quitTeardownStartGate.start()
      stopOrcadAutomationScheduler()
      stopResume?.()
      awaitAfterProfileSave(beginSshShutdown().then(() => {}))
    },
    { once: true }
  )
  registrar.handle(
    'ssh:submitCredential',
    (_event, args: { requestId: string; value: string | null }) => submitCredential(args)
  )
  const started = startSshApplication({
    onLaunchHoldsReady: options.onLaunchHoldsReady,
    store,
    runtime,
    register: (channel, operation) =>
      registrar.handle(channel, (_event, args: unknown) => operation(args)),
    beforeReady: () => installSshBridgeBeforeReady(store, runtime)
  })
  registerSshBrowseHandler(registrar, () => connectionManager)
  registerSshTerminalHandlers(
    registrar,
    runtime,
    process.parentPort ? (id) => options.pages.fullDelivery(id) : undefined
  )
  registrar.handle('runtimeEnvironments:retryConnectionsNow', retryConnectionsNow)
  if (!BACKEND_SAVED_SERVERS_ENABLED) {
    await started
    return
  }
  setRemovedServerStorageRetirement((environmentId, retiring) => {
    void retiring
      .catch(() => {})
      .then(() => callHost({ op: 'clearServerStorage', environmentId }))
      .catch(() => {
        console.warn('[runtime-environments] browser partition storage clear failed')
      })
  })
  registerSavedServerCalls(
    store,
    {
      ipc: registrar,
      isHostWindowDocument: (event) => resolveBackendSenderWindow(event.sender) !== null
    },
    () => runtime.parts.bots.getConnectorCloud()?.knownAccount() ?? null
  )
  await Promise.all([
    started,
    startBackendSavedRuntimeEnvironments(
      store,
      () => {
        void sendBackendHostPush(hostSend, null, RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL, [])
      },
      started.then(() => abortSignal.throwIfAborted()),
      runtime.parts.bots.getConnectorCloud()
    )
  ])
}
