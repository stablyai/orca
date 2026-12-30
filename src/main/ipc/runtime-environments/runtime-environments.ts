import { registerPairedRuntimeBrowserNextTabPlacement } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { createAiVaultAssociationObserver } from '../ai-vault/ai-vault-projection-dependency'
import { invalidateAiVaultHostLegCache } from '../ai-vault/ai-vault-host-leg-cache'
import { registerRuntimeEnvironmentSubscriptionHandlers } from './subscriptions/runtime-environment-subscription-handlers'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { isHostWindowDocument } from './host-window-document'
import { ipcMain } from 'electron'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import type { Store } from '../../persistence/loading-store/store'
import { recordRemoteLayoutFrame } from '../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import { registerSavedServerCalls } from './connectivity/runtime-environment-connectivity-handlers'
import { resetSharedControlSupport } from '../../runtime/environments/connections/runtime-environment-shared-control-support'
import { RUNTIME_ENVIRONMENT_HANDLER_CHANNELS } from './runtime-environment-handler-channels'
import { publishRuntimeEnvironmentCatalogChanged } from './catalog/runtime-environment-catalog-broadcast'
import {
  closePendingSubscriptions,
  invalidateRuntimeEnvironmentTransport,
  pendingSubscriptions,
  remoteRuntimeSubscriptions,
  savedRuntimeEnvironmentsStarted,
  startSavedRuntimeEnvironments
} from '../../runtime/environments/saved-runtime-environments'

const getUserDataPath = getRuntimeEnvironmentRegistryRoot
let handlersRegistered = false

export async function registerRuntimeEnvironmentHandlers(
  store: Store,
  readDesktopConnectorAccount: () => string | null,
  hostInitialization?: Promise<void>,
  shouldSkipRemoteLayoutFrame?: (environmentId: string) => boolean
): Promise<void> {
  closePendingSubscriptions()
  // Opening a desktop window on a running headless serve keeps its live owners and sockets intact.
  const keepLiveServeOwners = !handlersRegistered && savedRuntimeEnvironmentsStarted()
  handlersRegistered = true
  if (!keepLiveServeOwners) {
    // Direct re-registration must not accumulate binary-send listeners.
    resetSharedControlSupport()
  }
  for (const channel of RUNTIME_ENVIRONMENT_HANDLER_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  ipcMain.removeAllListeners('runtimeEnvironments:subscriptionBinary')
  const host = { ipc: ipcMain, isHostWindowDocument }
  registerSavedServerCalls(store, host, readDesktopConnectorAccount, registerDesktopServerCalls)
  registerRuntimeEnvironmentSubscriptionHandlers({
    createAssociationObserver: (environmentId, identity) =>
      createAiVaultAssociationObserver(environmentId, identity, invalidateAiVaultHostLegCache),
    getUserDataPath,
    remoteRuntimeSubscriptions,
    pendingSubscriptions,
    recordLayoutFrame: (environmentId, method, response) => {
      if (shouldSkipRemoteLayoutFrame?.(environmentId)) {
        return
      }
      // COMPAT(paired-legacy-mirror): older servers without layout.remoteClient.v1 mirror remote frames into profile-state.db.
      recordRemoteLayoutFrame(store.parts.remoteLayoutSnapshots, environmentId, method, response)
    }
  })
  await startSavedRuntimeEnvironments(
    store,
    publishRuntimeEnvironmentCatalogChanged,
    hostInitialization
  )
}

function registerDesktopServerCalls(store: Store): void {
  registerPairedRuntimeBrowserNextTabPlacement(async (environmentId) => {
    const { prepareRuntimeEnvironmentBrowserPlacement, lastKnownServerCanStream } =
      await import('../../runtime/environments/browser-hosting/runtime-environment-browser-placement')
    const enabled = store.getSettings().browserClientHostedRemoteEnabled !== false
    return prepareRuntimeEnvironmentBrowserPlacement(getUserDataPath(), {
      selector: environmentId,
      preference: 'auto',
      enabled,
      requireStatus: true
    }).catch((error) => {
      if (!enabled && lastKnownServerCanStream(environmentId)) {
        return { kind: 'server' }
      }
      throw error
    })
  })

  const invalidateTransport = invalidateRuntimeEnvironmentTransport
  registerLazyIpcHandleGroup(
    [
      'runtimeEnvironments:prepareBrowserClientHostPlacement',
      'runtimeEnvironments:browserClientHostViewer'
    ],
    async (ipc) => {
      const { registerRuntimeEnvironmentBrowserClientHostHandler } =
        await import('./browser-hosting/runtime-environment-browser-client-host-handler')
      registerRuntimeEnvironmentBrowserClientHostHandler(
        {
          getUserDataPath,
          getSettings: () => store.getSettings()
        },
        ipc
      )
    }
  )

  ipcMain.removeHandler('runtimeEnvironments:retryConnectionsNow')
  registerLazyIpcHandleGroup(['runtimeEnvironments:retryConnectionsNow'], async (ipc) => {
    const { registerRuntimeEnvironmentRecoveryHandler } =
      await import('./connectivity/runtime-environment-recovery-handler')
    registerRuntimeEnvironmentRecoveryHandler(ipc)
  })

  registerLazyIpcHandleGroup(['runtimeEnvironments:repairFromPairingCode'], async (ipc) => {
    const { registerRuntimeEnvironmentRepairHandler } =
      await import('./pairing/runtime-environment-repair-handler')
    registerRuntimeEnvironmentRepairHandler({ getUserDataPath, invalidateTransport }, ipc)
  })
}
