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
import { installOrcadMigrationSettledServerDrafts } from '../persistence/migrating-orcad-catalog/retained-source/orcad-migration-source-retention'
import { retireRemoteRuntimeTransports } from '../runtime/environments/connections/runtime-environment-transport-retirement'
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
  installOrcadMigrationSettledServerDrafts(
    runtime.parts.layout.remoteServerLayouts.partitions.overlay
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
      invalidateRuntimeEnvironmentTransport: retireRemoteRuntimeTransports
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
  await started
}
