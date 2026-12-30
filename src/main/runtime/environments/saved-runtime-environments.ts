import { keptSharedHostRegistry } from '../../bots/shared-with-me/shared-bot-host-key'
import { SharedBotHostStore } from '../../bots/shared-with-me/shared-bot-host-store'
import { onTeamSharingSwitched, teamSharingOn } from '../../bots/team-share/team-sharing-switch'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { holdLaunchReconnectOptOuts } from '../../ssh/application/ssh-host-user-disconnect'
import type {
  RetainedRemoteRuntimeSubscription,
  PendingRuntimeSubscription
} from './subscriptions/runtime-environment-subscription-setup'
import { getRuntimeEnvironmentRegistryRoot } from './catalog/runtime-environment-registry-root'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import type { Store } from '../../persistence/loading-store/store'
import { isRuntimeEnvironmentManuallyDisconnected } from './connectivity/runtime-environment-manual-disconnect'
import {
  closeRemoteRuntimeRequestConnection,
  getRuntimeEnvironmentStatusOwner
} from './connections/runtime-environment-request-connections'
import { createSavedRuntimeEnvironmentStatusActivator } from './status/runtime-environment-status-activation'
import { setRefusedPairingHandlers } from './pairing/runtime-environment-pairing-refusal-registry'
import { setManagedOrcadPairingRepairedListener } from '../../managed-server/lifecycle/orcad-managed-pairing-repaired-listener'
import { forgetManagedOrcadAutomaticFailures } from '../../managed-server/lifecycle/orcad-managed-loaded-state'
import {
  advanceRuntimeEnvironmentTransportGeneration,
  onRuntimeEnvironmentTransportGenerationRetired
} from './connections/runtime-environment-transport-generation'
import { setSharedControlSshTunnelPreparation } from './connections/runtime-environment-shared-control-policy'
import { retireStateOfRemovedEnvironments } from './catalog/removed-runtime-environment-state'
import { answersTeammateViewHere } from './teammate-view/teammate-view-channel'
import { readKnownRuntimeHostIds } from './catalog/runtime-known-host-ids'
import {
  keptSharedHostEnvironmentIds,
  setSharedHosts
} from '#shared/remote-runtime/pairing/shared-host-keys'
import { clientHostRouteIdentities } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import {
  createRemovedRuntimeEnvironmentReconciler,
  type RemovedRuntimeEnvironmentReconciler
} from './catalog/runtime-environment-removed-transports'
import { isTeammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { pairedTeammateViewHost } from '#shared/remote-runtime/pairing/paired-teammate-views'
import {
  listRuntimeEnvironmentTransportIds,
  retireRemoteRuntimeTransports
} from './connections/runtime-environment-transport-retirement'
import { advanceRuntimeEnvironmentCapabilityIncarnation } from './connections/runtime-environment-capability-evidence'
import { watchRuntimeEnvironmentPreference } from './catalog/runtime-environment-preference'
import { isGatedOffWslHost } from '../../wsl/host-lifecycle/wsl-host-gate'
import { resetDesktopBrowserBridgeEnvironment } from '../desktop-browser-bridge/desktop-browser-bridge-reconcile'

type DesktopRetirement = {
  retireMobileDesktopRelayEnvironment(id: string): void
  heldBrowserEnvironments?(): Iterable<string>
  retireBrowserClientHost?(id: string): Promise<void>
}
let desktop: DesktopRetirement | undefined
export function setSavedServerDesktopRetirement(value: DesktopRetirement): void {
  desktop = value
}

/** Streams windows hold open, by subscription id. */
export const remoteRuntimeSubscriptions = new Map<string, RetainedRemoteRuntimeSubscription>()
/** Streams still being set up, by subscription id. */
export const pendingSubscriptions = new Map<string, PendingRuntimeSubscription>()
const getUserDataPath = getRuntimeEnvironmentRegistryRoot

export function closePendingSubscriptions(): void {
  for (const pending of pendingSubscriptions.values()) {
    pending.close()
  }
  pendingSubscriptions.clear()
}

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
 *  and each re-checks its server's pairing before it registers. A teammate view this computer
 *  answers itself reaches no server. */
function listHeldEnvironmentIds(): Set<string> {
  const held = listRuntimeEnvironmentTransportIds()
  for (const subscription of remoteRuntimeSubscriptions.values()) {
    held.add(subscription.environmentId)
  }
  for (const environmentId of desktop?.heldBrowserEnvironments?.() ??
    clientHostRouteIdentities.keys()) {
    held.add(environmentId)
  }
  for (const environmentId of held) {
    if (answersTeammateViewHere(environmentId)) {
      held.delete(environmentId)
    }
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
  desktop?.retireMobileDesktopRelayEnvironment(environmentId)
  resetDesktopBrowserBridgeEnvironment(environmentId)
  await reactivateRuntimeEnvironmentStatus(environmentId)
  return desktop?.retireBrowserClientHost?.(environmentId)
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

let stopSharingWatch: (() => void) | undefined
let stopPreferenceWatch: (() => void) | undefined
let retireRemovedHosts: (() => Promise<void>) | null = null
let removedServers: RemovedRuntimeEnvironmentReconciler | undefined
let savedEnvironmentsRoot: string | null = null
let savedEnvironmentsGeneration = 0

/** Whether this profile's saved servers were started; headless serve does so before any window. */
export function savedRuntimeEnvironmentsStarted(): boolean {
  return savedEnvironmentsRoot === getUserDataPath()
}

/** A newly connected desktop can still hold pages for a server removed while the core was down. */
export function reconcileHeldBrowserEnvironments(): void {
  removedServers?.request()
}

/** A share ended or was removed: its host's saved session goes now, not at a later restart. */
export function retireStateOfEndedSharedHosts(): Promise<void> {
  return retireRemovedHosts?.() ?? Promise.resolve()
}

export function startBackendSavedRuntimeEnvironments(
  store: Store,
  publishCatalogChanged: () => void,
  hostInitialization: Promise<void>,
  cloud: Pick<ConnectorCloud, 'knownAccount' | 'onAccountSwitched'> | null
): Promise<void> {
  const kept = new SharedBotHostStore(
    getUserDataPath(),
    () => cloud?.knownAccount() ?? null,
    'preserve'
  )
  const loaded = kept.load()
  setSharedHosts(
    keptSharedHostRegistry(
      kept,
      (among) => kept.readable(among),
      () => loaded,
      teamSharingOn
    )
  )
  const closeSharedHosts = (): void => {
    // A teammate view holds its own socket, separate from the shared agent's.
    const shared = new Set(kept.list().map((entry) => entry.environmentId))
    for (const id of listHeldEnvironmentIds()) {
      if (shared.has(id) || (isTeammateViewOwner(id) && !pairedTeammateViewHost(id))) {
        retireRemoteRuntimeTransports(id)
        closeSubscriptionsForEnvironment(id)
      }
    }
    publishCatalogChanged()
  }
  cloud?.onAccountSwitched(closeSharedHosts)
  stopSharingWatch?.()
  stopSharingWatch = onTeamSharingSwitched((on) => {
    if (!on) {
      closeSharedHosts()
    }
  })
  return startSavedRuntimeEnvironments(store, publishCatalogChanged, hostInitialization)
}

/** Saved servers' status and removal, owned by main whether or not a window opens (headless serve). */
export async function startSavedRuntimeEnvironments(
  store: Store,
  publishCatalogChanged: () => void,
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
  setSharedControlSshTunnelPreparation(async (environmentId) => {
    const { reopenSshTunnelBeforeControlDial } =
      await import('./managed-orcad/runtime-environment-control-tunnel')
    await reopenSshTunnelBeforeControlDial(getUserDataPath(), environmentId)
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
      publishCatalogChanged()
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
