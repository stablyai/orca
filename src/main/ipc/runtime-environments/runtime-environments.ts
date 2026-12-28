import { createAiVaultAssociationObserver } from '../ai-vault/ai-vault-projection-dependency'
import { invalidateAiVaultHostLegCache } from '../ai-vault/ai-vault-host-leg-cache'
import { registerRuntimeEnvironmentSubscriptionHandlers } from './subscriptions/runtime-environment-subscription-handlers'
import { ipcMain } from 'electron'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import type { Store } from '../../persistence/loading-store/store'
import {
  recordRemoteLayoutFrame,
  type RemoteLayoutSnapshotStore
} from '../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import { noteWslHostWorktreeListing } from '../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import { recordHostRepoCatalogAnswer } from '../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import {
  registerRuntimeEnvironmentConnectivityHandlers,
  registerRuntimeEnvironmentPassiveHandlers
} from './connectivity/runtime-environment-connectivity-handlers'
import { getRuntimeEnvironmentStatusSnapshots } from '../../runtime/environments/connections/runtime-environment-request-connections'
import { resetSharedControlSupport } from '../../runtime/environments/connections/runtime-environment-shared-control-support'
import { RUNTIME_ENVIRONMENT_HANDLER_CHANNELS } from './runtime-environment-handler-channels'
import { registerLazyRuntimeEnvironmentHandlers } from './lazy-runtime-environment-handlers'
import { registerRuntimeEnvironmentPortForwardHandlers } from './port-forwarding/runtime-environment-port-forward-handlers'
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
  liveTabFramesOf?: (environmentId: string) => RemoteLayoutSnapshotStore | undefined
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
  registerRuntimeEnvironmentConnectivityHandlers({
    store,
    getUserDataPath,
    invalidateTransport: invalidateRuntimeEnvironmentTransport
  })
  registerRuntimeEnvironmentPortForwardHandlers({
    getUserDataPath,
    savedForwards: store.parts.pairedPortForwards,
    getStatusSnapshots: getRuntimeEnvironmentStatusSnapshots
  })
  registerRuntimeEnvironmentPassiveHandlers(
    getUserDataPath,
    readDesktopConnectorAccount,
    (environment, method, response) => {
      recordHostRepoCatalogAnswer(
        store.parts.hostRepoCatalogSnapshots,
        environment,
        method,
        response
      )
      noteWslHostWorktreeListing(environment, method, response)
    },
    store
  )
  registerLazyRuntimeEnvironmentHandlers({
    store,
    getUserDataPath,
    invalidateTransport: invalidateRuntimeEnvironmentTransport
  })
  registerRuntimeEnvironmentSubscriptionHandlers({
    createAssociationObserver: (environmentId, identity) =>
      createAiVaultAssociationObserver(environmentId, identity, invalidateAiVaultHostLegCache),
    getUserDataPath,
    remoteRuntimeSubscriptions,
    pendingSubscriptions,
    recordLayoutFrame: (environmentId, method, response) => {
      // COMPAT(paired-legacy-mirror): older servers without layout.remoteClient.v1 mirror remote frames into profile-state.db.
      const saved = store.parts.remoteLayoutSnapshots
      recordRemoteLayoutFrame(
        liveTabFramesOf?.(environmentId) ?? saved,
        environmentId,
        method,
        response
      )
    }
  })
  await startSavedRuntimeEnvironments(
    store,
    publishRuntimeEnvironmentCatalogChanged,
    hostInitialization
  )
}
