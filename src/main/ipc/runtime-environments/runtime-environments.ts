import { holdLaunchReconnectOptOuts } from '../ssh/ssh-host-user-disconnect'
import { createAiVaultAssociationObserver } from '../ai-vault/ai-vault-projection-dependency'
import { invalidateAiVaultHostLegCache } from '../ai-vault/ai-vault-host-leg-cache'
import { registerRuntimeEnvironmentSubscriptionHandlers } from './subscriptions/runtime-environment-subscription-handlers'
import type {
  RetainedRemoteRuntimeSubscription,
  PendingRuntimeSubscription
} from './subscriptions/runtime-environment-subscription-setup'
import { ipcMain } from 'electron'
import { getRuntimeEnvironmentRegistryRoot } from './catalog/runtime-environment-registry-root'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { Store } from '../../persistence/loading-store/store'
import { recordRemoteLayoutFrame } from '../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import { recordHostRepoCatalogAnswer } from '../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import {
  registerRuntimeEnvironmentConnectivityHandlers,
  registerRuntimeEnvironmentPassiveHandlers
} from './connectivity/runtime-environment-connectivity-handlers'
import { isRuntimeEnvironmentManuallyDisconnected } from './connectivity/runtime-environment-manual-disconnect'
import {
  closeRemoteRuntimeRequestConnection,
  getRuntimeEnvironmentStatusOwner
} from './connections/runtime-environment-request-connections'
import { setRefusedPairingHandlers } from './pairing/runtime-environment-pairing-refusal-registry'
import { setManagedOrcadPairingRepairedListener } from '../../managed-server/lifecycle/orcad-managed-pairing-repaired-listener'
import { forgetManagedOrcadAutomaticFailures } from '../../managed-server/lifecycle/orcad-managed-tunnel'
import {
  advanceRuntimeEnvironmentTransportGeneration,
  onRuntimeEnvironmentTransportGenerationRetired
} from './connections/runtime-environment-transport-generation'
import { resetSharedControlSupport } from './connections/runtime-environment-shared-control-support'
import { RUNTIME_ENVIRONMENT_HANDLER_CHANNELS } from './runtime-environment-handler-channels'
import { registerLazyRuntimeEnvironmentHandlers } from './lazy-runtime-environment-handlers'
import { reconcileOrphanedRuntimeSessions } from './catalog/runtime-environment-session-reconcile'
import { readSavedRuntimeEnvironmentIds } from './catalog/runtime-environment-saved-ids'
import {
  capturePairedRuntimeBrowserClientHostIncarnations,
  hasLoadedPairedRuntimeBrowserClientHosts,
  listPairedRuntimeBrowserClientHostEnvironmentIds
} from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import {
  forgetPortForwardsOfRemovedEnvironments,
  registerRuntimeEnvironmentPortForwardHandlers
} from './port-forwarding/runtime-environment-port-forward-handlers'
import { advanceRuntimeEnvironmentCapabilityIncarnation } from './connections/runtime-environment-capability-evidence'
import { retireMobileDesktopRelayEnvironments } from './mobile-relay/runtime-environment-mobile-relay-hosts'
import { watchRuntimeEnvironmentPreference } from './catalog/runtime-environment-preference'
import { publishRuntimeEnvironmentCatalogChanged } from './catalog/runtime-environment-catalog-broadcast'
import { isGatedOffWslHost } from '../../wsl/host-lifecycle/wsl-host-gate'
import {
  detachDesktopBrowserBridgeEnvironments,
  resetDesktopBrowserBridgeEnvironment
} from '../browser/desktop-browser-bridge-reconcile'
import {
  watchRemovedRuntimeEnvironments,
  type RemovedRuntimeEnvironmentRetirementStep
} from './catalog/runtime-environment-removal-watch'

const remoteRuntimeSubscriptions = new Map<string, RetainedRemoteRuntimeSubscription>()
const getUserDataPath = getRuntimeEnvironmentRegistryRoot

function closeSubscriptionsForEnvironments(environmentIds: ReadonlySet<string>): void {
  for (const pending of pendingSubscriptions.values()) {
    if (environmentIds.has(pending.environmentId)) {
      pending.close()
    }
  }
  closeEstablishedSubscriptionsForEnvironments(environmentIds)
}

function closeEstablishedSubscriptionsForEnvironments(environmentIds: ReadonlySet<string>): number {
  let closed = 0
  // Removed runtimes must release terminal/browser sockets before renderer teardown.
  for (const [subscriptionId, subscription] of remoteRuntimeSubscriptions) {
    if (!environmentIds.has(subscription.environmentId)) {
      continue
    }
    closed += 1
    remoteRuntimeSubscriptions.delete(subscriptionId)
    // Isolate close and notification failures so neither strands this environment's sibling subscriptions.
    try {
      subscription.close()
    } catch (error) {
      console.warn('[runtime-environments] subscription close failed during retirement:', error)
    }
    try {
      // Shared-control logical close does not call back.
      subscription.notifyClosed()
    } catch (error) {
      console.warn('[runtime-environments] subscription close notice failed:', error)
    }
  }
  return closed
}
// A retired generation's frames are discarded (runtime-environment-subscription-handlers.ts), so its
// streams must close and tell their renderers, which resubscribe from where they left off. Streams
// still being set up fail their own generation check instead.
onRuntimeEnvironmentTransportGenerationRetired((environmentIds) => {
  const closed = closeEstablishedSubscriptionsForEnvironments(environmentIds)
  if (closed > 0) {
    console.warn(`[runtime-environments] transport retired; reopening ${closed} stream(s)`, {
      environmentIds: [...environmentIds]
    })
  }
})

/** Returns once the environment's client-hosted browser pages have been released. */
export async function invalidateRuntimeEnvironmentTransport(environmentId: string): Promise<void> {
  const environmentIds = new Set([environmentId])
  // Same-ID re-pairing must retire every transport authenticated as the former peer.
  advanceRuntimeEnvironmentCapabilityIncarnation(environmentId)
  advanceRuntimeEnvironmentTransportGeneration(environmentId)
  closeRemoteRuntimeRequestConnection(environmentId)
  closeSubscriptionsForEnvironments(environmentIds)
  retireMobileDesktopRelayEnvironments(environmentIds)
  resetDesktopBrowserBridgeEnvironment(environmentId)
  await reactivateRuntimeEnvironmentStatus(environmentId)
  if (!hasLoadedPairedRuntimeBrowserClientHosts()) {
    return
  }
  const { retirePairedRuntimeBrowserClientHostEnvironment } =
    await import('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime')
  return retirePairedRuntimeBrowserClientHostEnvironment(
    environmentId,
    new Error('Runtime environment transport was invalidated')
  ).then(
    () => undefined,
    (error) => {
      console.warn('[runtime-environments] browser client host retirement failed:', error)
    }
  )
}

/** Desktop-only holders beyond the cached sockets: renderer streams and browser leases. */
function listDesktopRuntimeEnvironmentIdsHoldingTransports(): Set<string> {
  const ids = new Set(listPairedRuntimeBrowserClientHostEnvironmentIds())
  for (const subscription of remoteRuntimeSubscriptions.values()) {
    ids.add(subscription.environmentId)
  }
  for (const pending of pendingSubscriptions.values()) {
    ids.add(pending.environmentId)
  }
  return ids
}

const DESKTOP_REMOVED_RUNTIME_ENVIRONMENT_RETIREMENT: readonly RemovedRuntimeEnvironmentRetirementStep[] =
  [
    { name: 'subscriptions', run: closeSubscriptionsForEnvironments },
    { name: 'mobile-relay', run: retireMobileDesktopRelayEnvironments },
    { name: 'desktop-browser-bridge', run: detachDesktopBrowserBridgeEnvironments },
    {
      name: 'browser-client-host',
      run: async (environmentIds) => {
        // Captured before the lazy import: a same-id re-add starting meanwhile keeps its lease.
        const held = capturePairedRuntimeBrowserClientHostIncarnations(environmentIds)
        if (held.size === 0) {
          return
        }
        // Loaded only when this desktop actually holds one: the runtime is lazy (no lease, no load).
        const { retirePairedRuntimeBrowserClientHostIncarnation } =
          await import('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime')
        const leased = [...held]
        const results = await Promise.allSettled(
          leased.map(([environmentId, incarnation]) =>
            retirePairedRuntimeBrowserClientHostIncarnation(
              environmentId,
              incarnation,
              new Error('Runtime environment was removed')
            )
          )
        )
        return leased.flatMap(([environmentId], index) =>
          results[index].status === 'rejected' ? [environmentId] : []
        )
      }
    }
  ]

/** The desktop's removal watch: every host's socket retirement plus its streams, relays and leases. */
export function watchRemovedRuntimeEnvironmentTransports(userDataPath: string): () => void {
  return watchRemovedRuntimeEnvironments(userDataPath, {
    listHeldIds: listDesktopRuntimeEnvironmentIdsHoldingTransports,
    steps: DESKTOP_REMOVED_RUNTIME_ENVIRONMENT_RETIREMENT
  })
}

/** CLI update/rollback re-pairing needs a new status owner to publish the saved revision to renderers. */
async function reactivateRuntimeEnvironmentStatus(environmentId: string): Promise<void> {
  const userDataPath = getUserDataPath()
  if (
    isRuntimeEnvironmentManuallyDisconnected(environmentId) ||
    !(await listEnvironments(userDataPath)).some(
      (environment) => environment.id === environmentId && !isGatedOffWslHost(environment)
    )
  ) {
    return
  }
  ;(await getRuntimeEnvironmentStatusOwner(userDataPath, environmentId)).activate()
}

/** One registry read proves which servers are gone; their sessions and port forwards go with them. */
async function retireStateOfRemovedEnvironments(store: Store): Promise<void> {
  const known = await readSavedRuntimeEnvironmentIds(getUserDataPath())
  try {
    reconcileOrphanedRuntimeSessions(store, known)
  } catch (error) {
    console.warn('[runtime-environments] orphaned session reconcile failed:', error)
  }
  await forgetPortForwardsOfRemovedEnvironments(known)
}

const pendingSubscriptions = new Map<string, PendingRuntimeSubscription>()
let stopPreferenceWatch: (() => void) | undefined

export async function registerRuntimeEnvironmentHandlers(
  store: Store,
  hostInitialization?: Promise<void>
): Promise<void> {
  stopPreferenceWatch?.()
  stopPreferenceWatch = watchRuntimeEnvironmentPreference(store, getUserDataPath(), async () => {
    // CLI and recipe removals skip the Settings path; drop their session partitions here too.
    await retireStateOfRemovedEnvironments(store)
    publishRuntimeEnvironmentCatalogChanged()
  })
  for (const pending of pendingSubscriptions.values()) {
    pending.close()
  }
  pendingSubscriptions.clear()
  // Direct re-registration must not accumulate binary-send listeners.
  resetSharedControlSupport()
  for (const channel of RUNTIME_ENVIRONMENT_HANDLER_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  ipcMain.removeAllListeners('runtimeEnvironments:subscriptionBinary')
  registerRuntimeEnvironmentConnectivityHandlers({
    store,
    getUserDataPath,
    invalidateTransport: invalidateRuntimeEnvironmentTransport
  })
  registerRuntimeEnvironmentPortForwardHandlers({ getUserDataPath, store })
  registerRuntimeEnvironmentPassiveHandlers(getUserDataPath, (environment, method, response) =>
    recordHostRepoCatalogAnswer(store, environment, method, response)
  )
  setManagedOrcadPairingRepairedListener(invalidateRuntimeEnvironmentTransport)
  setRefusedPairingHandlers({
    recover: async (environmentId) => {
      const { recoverRefusedManagedPairing } =
        await import('./pairing/runtime-environment-managed-pairing-refusal')
      return await recoverRefusedManagedPairing(getUserDataPath(), environmentId)
    },
    sharedControl: async (environmentId) => {
      const { handleManagedSharedControlRefusal } =
        await import('./pairing/runtime-environment-managed-pairing-refusal')
      return await handleManagedSharedControlRefusal(getUserDataPath(), environmentId)
    },
    connectRequested: (environmentId) =>
      forgetManagedOrcadAutomaticFailures(getUserDataPath(), environmentId)
  })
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
    recordLayoutFrame: (environmentId, method, response) =>
      recordRemoteLayoutFrame(store, environmentId, method, response)
  })
  await hostInitialization
  await holdLaunchReconnectOptOuts(store.getSshTargets?.() ?? [])
  await retireStateOfRemovedEnvironments(store)
  await Promise.all(
    (await listEnvironments(getUserDataPath())).map(async (environment) => {
      if (
        !isRuntimeEnvironmentManuallyDisconnected(environment.id) &&
        !isGatedOffWslHost(environment)
      ) {
        const owner = await getRuntimeEnvironmentStatusOwner(getUserDataPath(), environment.id)
        if (!isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
          owner.activate()
        }
      }
    })
  )
}
