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
  getRuntimeEnvironmentStatusOwner,
  getRuntimeEnvironmentStatusSnapshots
} from './connections/runtime-environment-request-connections'
import { createSavedRuntimeEnvironmentStatusActivator } from './status/runtime-environment-status-activation'
import { setRefusedPairingHandlers } from './pairing/runtime-environment-pairing-refusal-registry'
import { setManagedOrcadPairingRepairedListener } from '../../managed-server/lifecycle/orcad-managed-pairing-repaired-listener'
import { forgetManagedOrcadAutomaticFailures } from '../../managed-server/lifecycle/orcad-managed-loaded-state'
import {
  advanceRuntimeEnvironmentTransportGeneration,
  onRuntimeEnvironmentTransportGenerationRetired
} from './connections/runtime-environment-transport-generation'
import { resetSharedControlSupport } from './connections/runtime-environment-shared-control-support'
import { RUNTIME_ENVIRONMENT_HANDLER_CHANNELS } from './runtime-environment-handler-channels'
import { registerLazyRuntimeEnvironmentHandlers } from './lazy-runtime-environment-handlers'
import { reconcileOrphanedRuntimeSessions } from './catalog/runtime-environment-session-reconcile'
import { isRelayedThroughAny } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { forgetRemovedRuntimeEnvironments } from './catalog/runtime-environment-removal-hooks'
import { isKeptRuntimeHost, readKnownRuntimeHostIds } from './catalog/runtime-known-host-ids'
import { keptSharedHostEnvironmentIds } from '../../../shared/remote-runtime/pairing/shared-host-keys'
import {
  clientHostRouteIdentities,
  hasLoadedPairedRuntimeBrowserClientHosts
} from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import {
  createRemovedRuntimeEnvironmentReconciler,
  type RemovedRuntimeEnvironmentReconciler
} from './catalog/runtime-environment-removed-transports'
import { listRuntimeEnvironmentTransportIds } from './connections/runtime-environment-transport-retirement'
import {
  forgetPortForwardsOfRemovedEnvironments,
  registerRuntimeEnvironmentPortForwardHandlers
} from './port-forwarding/runtime-environment-port-forward-handlers'
import { advanceRuntimeEnvironmentCapabilityIncarnation } from './connections/runtime-environment-capability-evidence'
import { retireMobileDesktopRelayEnvironment } from './mobile-relay/runtime-environment-mobile-relay-hosts'
import { watchRuntimeEnvironmentPreference } from './catalog/runtime-environment-preference'
import { publishRuntimeEnvironmentCatalogChanged } from './catalog/runtime-environment-catalog-broadcast'
import { isGatedOffWslHost } from '../../wsl/host-lifecycle/wsl-host-gate'
import { resetDesktopBrowserBridgeEnvironment } from '../browser/desktop-browser-bridge-reconcile'

const remoteRuntimeSubscriptions = new Map<string, RetainedRemoteRuntimeSubscription>()
const getUserDataPath = getRuntimeEnvironmentRegistryRoot

function closeSubscriptionsForEnvironment(environmentId: string): void {
  for (const pending of pendingSubscriptions.values()) {
    if (pending.environmentId === environmentId) {
      pending.close()
    }
  }
  closeEstablishedSubscriptionsForEnvironment(environmentId)
}

function closeEstablishedSubscriptionsForEnvironment(environmentId: string): number {
  let closed = 0
  // Removed runtimes must release terminal/browser sockets before renderer teardown.
  for (const [subscriptionId, subscription] of remoteRuntimeSubscriptions) {
    if (subscription.environmentId !== environmentId) {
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
onRuntimeEnvironmentTransportGenerationRetired((environmentId) => {
  const closed = closeEstablishedSubscriptionsForEnvironment(environmentId)
  if (closed > 0) {
    console.warn(`[runtime-environments] transport retired; reopening ${closed} stream(s)`, {
      environmentId
    })
  }
})

/** Servers anything on this desktop holds open: sockets, status owners, streams, browser routes.
 *  Setups still pending are not listed: their key is the renderer's selector until they resolve,
 *  and each re-checks its server's pairing before it registers. */
function listHeldEnvironmentIds(): Set<string> {
  const held = listRuntimeEnvironmentTransportIds()
  for (const subscription of remoteRuntimeSubscriptions.values()) {
    held.add(subscription.environmentId)
  }
  for (const environmentId of clientHostRouteIdentities.keys()) {
    held.add(environmentId)
  }
  return held
}

/** Returns once the environment's client-hosted browser pages have been released. */
export async function invalidateRuntimeEnvironmentTransport(environmentId: string): Promise<void> {
  // Same-ID re-pairing must retire every transport authenticated as the former peer.
  advanceRuntimeEnvironmentCapabilityIncarnation(environmentId)
  advanceRuntimeEnvironmentTransportGeneration(environmentId)
  closeRemoteRuntimeRequestConnection(environmentId)
  closeSubscriptionsForEnvironment(environmentId)
  retireMobileDesktopRelayEnvironment(environmentId)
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

/** The known hosts prove which are gone; their sessions and port forwards go with them. */
async function retireStateOfRemovedEnvironments(store: Store): Promise<void> {
  const known = await readKnownRuntimeHostIds(getUserDataPath())
  if (known) {
    // First, so a connection retired later has no unsaved texts to hand back to a dropped session.
    await forgetRemovedRuntimeEnvironments(
      (id) => isKeptRuntimeHost(id, known) || isRelayedThroughAny(id, known)
    )
  }
  try {
    reconcileOrphanedRuntimeSessions(store, known)
  } catch (error) {
    console.warn('[runtime-environments] orphaned session reconcile failed:', error)
  }
  await forgetPortForwardsOfRemovedEnvironments(known)
}

const pendingSubscriptions = new Map<string, PendingRuntimeSubscription>()
let stopPreferenceWatch: (() => void) | undefined
let retireRemovedHosts: (() => Promise<void>) | null = null
let removedServers: RemovedRuntimeEnvironmentReconciler | undefined
let savedEnvironmentsRoot: string | null = null
let savedEnvironmentsGeneration = 0
let handlersRegistered = false

/** A share ended or was removed: its host's saved session goes now, not at a later restart. */
export function retireStateOfEndedSharedHosts(): Promise<void> {
  return retireRemovedHosts?.() ?? Promise.resolve()
}

/** Saved servers' status and removal, owned by main whether or not a window opens (headless serve). */
export async function startSavedRuntimeEnvironments(
  store: Store,
  hostInitialization?: Promise<void>
): Promise<void> {
  stopPreferenceWatch?.()
  removedServers?.stop()
  const generation = ++savedEnvironmentsGeneration
  const isCurrent = (): boolean => generation === savedEnvironmentsGeneration
  savedEnvironmentsRoot = getUserDataPath()
  const statusActivator = createSavedRuntimeEnvironmentStatusActivator(getUserDataPath, isCurrent)
  // Settings' Remove invalidates its own server; a CLI or script removal only rewrites the
  // registry, and the server's sockets would otherwise redial until restart (#20995).
  const reconciler = createRemovedRuntimeEnvironmentReconciler({
    // The kept shares load first, so the saved list is the read's last step: a same-id re-add
    // written while they load is then in it, not in a gap between the read and the retirement.
    load: async () => void (await keptSharedHostEnvironmentIds()),
    readKnown: () => readKnownRuntimeHostIds(getUserDataPath()),
    listHeldIds: listHeldEnvironmentIds,
    retire: (environmentId) => {
      // Its owner goes with it, so a same-id re-add the next pass lists counts as new.
      statusActivator.forget(environmentId)
      return invalidateRuntimeEnvironmentTransport(environmentId)
    }
  })
  removedServers = reconciler
  retireRemovedHosts = () => retireStateOfRemovedEnvironments(store)
  setManagedOrcadPairingRepairedListener(invalidateRuntimeEnvironmentTransport)
  setRefusedPairingHandlers({
    recover: async (environmentId) => {
      const { recoverRefusedManagedPairing } =
        await import('./pairing/runtime-environment-managed-pairing-refusal')
      return await recoverRefusedManagedPairing(getUserDataPath(), environmentId)
    },
    sharedControl: async (environmentId, refusedPairingKey) => {
      const { handleManagedSharedControlRefusal } =
        await import('./pairing/runtime-environment-managed-pairing-refusal')
      return await handleManagedSharedControlRefusal(
        getUserDataPath(),
        environmentId,
        refusedPairingKey
      )
    },
    connectRequested: (environmentId) =>
      forgetManagedOrcadAutomaticFailures(getUserDataPath(), environmentId)
  })
  const launchReady = (async () => {
    await hostInitialization
    await holdLaunchReconnectOptOuts(store.getSshTargets?.() ?? [])
  })()
  stopPreferenceWatch = watchRuntimeEnvironmentPreference(store, getUserDataPath(), async () => {
    if (!isCurrent()) {
      return
    }
    reconciler.request()
    try {
      // CLI and recipe removals skip the Settings path; drop their session partitions here too.
      await retireStateOfRemovedEnvironments(store)
      if (!isCurrent()) {
        return
      }
      publishRuntimeEnvironmentCatalogChanged()
      // Headless serve has no window to open status for a server saved while it runs (CLI add).
      await launchReady
      if (!isCurrent()) {
        return
      }
      await statusActivator.activate({ onlyNew: true })
    } catch (error) {
      console.warn('[runtime-environments] registry watch update failed:', error)
    }
  })
  await launchReady
  if (!isCurrent()) {
    return
  }
  reconciler.request()
  await retireStateOfRemovedEnvironments(store)
  if (!isCurrent()) {
    return
  }
  await statusActivator.activate()
}

export async function registerRuntimeEnvironmentHandlers(
  store: Store,
  readDesktopConnectorAccount: () => string | null,
  hostInitialization?: Promise<void>,
  shouldSkipRemoteLayoutFrame?: (environmentId: string) => boolean
): Promise<void> {
  for (const pending of pendingSubscriptions.values()) {
    pending.close()
  }
  pendingSubscriptions.clear()
  // Opening a desktop window on a running headless serve keeps its live owners and sockets intact.
  const keepLiveServeOwners = !handlersRegistered && savedEnvironmentsRoot === getUserDataPath()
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
    (environment, method, response) =>
      recordHostRepoCatalogAnswer(
        store.parts.hostRepoCatalogSnapshots,
        environment,
        method,
        response
      ),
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
      if (shouldSkipRemoteLayoutFrame?.(environmentId)) {
        return
      }
      // COMPAT(paired-legacy-mirror): older servers without layout.remoteClient.v1 mirror remote frames into profile-state.db.
      recordRemoteLayoutFrame(store.parts.remoteLayoutSnapshots, environmentId, method, response)
    }
  })
  await startSavedRuntimeEnvironments(store, hostInitialization)
}
