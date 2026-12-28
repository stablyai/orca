import { BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL } from '#shared/backend/backend-control-lane'
import { hasLiveFullWindowOrFallback } from '../host/full-window-broadcast-port'
import { quitTeardownStartGate } from '../host/quit-teardown-start-gate'
import { retryConnectionsNow } from '../ipc/runtime-environments/connectivity/runtime-environment-retry'
import { registerSshBrowseHandler } from '../ipc/ssh/ssh-browse'
import { installSshBridgeBeforeReady } from '../ipc/ssh/ssh-connect-flow'
import { submitCredential } from '../ipc/ssh/ssh-passphrase'
import { beginSshShutdown } from '../ipc/ssh/ssh-shutdown-drain'
import { setNodeDistMirrorSettingReader } from '../node-runtime/node-dist-mirror-setting'
import { stopOrcadAutomationScheduler } from '../orcad/host-runtime/orcad-automations'
import { installDesktopServerLayouts } from '../startup/runtime-startup/desktop-server-layouts'
import {
  invalidateRuntimeEnvironmentTransport,
  startBackendSavedRuntimeEnvironments
} from '../runtime/environments/saved-runtime-environments'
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
  'runtime' | 'store' | 'registerCleanup' | 'userDataPath' | 'coreIpcHost' | 'hostSend' | 'callHost'
> & {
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
  setNodeDistMirrorSettingReader(() => store.getSettings().nodeDistMirrorUrl)
  installDesktopServerLayouts(
    runtime,
    store,
    options.userDataPath,
    options.registerCleanup,
    runtime.windowOwnership.listRegisteredWindowKeys,
    (environmentId, frozen) => {
      void hostSend(null, 'session:pure-client-frozen-changed', [{ environmentId, frozen }])
    }
  )
  setSshDesktopHost({
    hasDocument,
    publish(channel, payload) {
      if (!hasDocument()) {
        return false
      }
      void sendBackendHostPush(hostSend, null, channel, [payload])
      return true
    },
    loadRuntimeTransports: async () => ({
      invalidateRuntimeEnvironmentTransport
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
  registrar.handle('runtimeEnvironments:retryConnectionsNow', retryConnectionsNow)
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
    () => runtime.getConnectorCloud()?.knownAccount() ?? null
  )
  await Promise.all([
    started,
    startBackendSavedRuntimeEnvironments(
      store,
      () => {
        void sendBackendHostPush(hostSend, null, RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL, [])
      },
      started.then(() => abortSignal.throwIfAborted())
    )
  ])
}
