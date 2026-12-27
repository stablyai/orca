import { HOST_LOST_EXIT_CAUSE } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../../endpoint/identity/daemon-endpoint-incarnation'
import { safeCallback } from '../../launch/daemon-cleanup-probes'
import {
  DaemonEndpointOwnershipError,
  releaseDaemonAdoptionLease
} from '../../launch/daemon-endpoint-adoption'
import type { DaemonSpawner } from '../../launch/daemon-spawner'
import type {
  DaemonProcessHandle,
  OnIncumbentReplacedCallback
} from '../../launch/daemon-spawner-types'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { adoptRetainedRelay } from '../routing/daemon-legacy-adapters'
import { isHoldingForNewerProtocolDaemon } from '../routing/daemon-newer-protocol-hold'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import {
  getCurrentDaemonAdapter,
  getLegacyDaemonAdapters,
  inventoriesCurrentDaemon,
  type DaemonProvider
} from './daemon-provider-routing'
import { getRetainedRelayClients } from './daemon-provider-state'

/** Tear down local PTYs and primary relay client only if still bound to expectedOwner (never a reauthenticated successor). */
export function teardownRestartTargetIfStillOwned(params: {
  expectedOwner: DaemonEndpointIdentity
  currentOnly: DaemonPtyAdapter
  currentAdapter: DaemonProvider
  primaryRelayHost: DaemonClient | null
  endRelays: (client: DaemonClient | null) => void
}): void {
  const sameHost = (id: DaemonEndpointIdentity | null | undefined): boolean =>
    !id || sameEndpointIdentity(params.expectedOwner, id)
  const latestAdapter =
    params.currentOnly.getLatestObservedDaemonIdentity?.() ??
    params.currentOnly.getDaemonIdentity() ??
    params.currentOnly.getLastAuthenticatedDaemonIdentity?.()
  if (!sameHost(latestAdapter)) {
    return
  }
  const { currentAdapter } = params
  const restartExit = { replacedByRestart: true as const, cause: HOST_LOST_EXIT_CAUSE }
  safeCallback(() => params.currentOnly.fanoutSyntheticExits(-1, restartExit))
  if (currentAdapter instanceof DegradedDaemonPtyProvider) {
    safeCallback(() => currentAdapter.fanoutCurrentDaemonSyntheticExits(-1, restartExit))
  }
  const latestRelay =
    params.primaryRelayHost?.getDaemonIdentity?.() ??
    params.primaryRelayHost?.getLastHelloDaemonIdentity?.()
  if (sameHost(latestRelay)) {
    safeCallback(() => params.endRelays(params.primaryRelayHost))
  }
}

export function createRestartIncumbentReplacedHandler(params: {
  expectedOwner: DaemonEndpointIdentity
  retireIncarnation: (
    identity: DaemonPidOwner,
    options?: { matchOnly?: boolean; provenStopped?: boolean }
  ) => void
  markProvenStopped?: (identity: DaemonPidOwner) => void
  onUnprovenLiveOwner?: (identity: DaemonPidOwner) => void
  onExpectedStopped: () => void
}): OnIncumbentReplacedCallback {
  return (incumbent, details) => {
    if (!incumbent) {
      return
    }
    if (details?.unprovenLiveOwner) {
      params.onUnprovenLiveOwner?.(incumbent)
      return
    }
    if (details?.confirmedAbsentOnly) {
      params.markProvenStopped?.(incumbent)
      if (sameEndpointIdentity(params.expectedOwner, incumbent)) {
        params.onExpectedStopped()
      }
      return
    }
    if (sameEndpointIdentity(params.expectedOwner, incumbent)) {
      params.retireIncarnation(params.expectedOwner, { provenStopped: details?.provenStopped })
      params.onExpectedStopped()
    } else {
      // Retire any specifically host-killed child (e.g. failed lease cleanup) without tearing down expectedOwner.
      params.retireIncarnation(incumbent, {
        matchOnly: true,
        provenStopped: details?.provenStopped
      })
    }
  }
}

export function requireFreshDaemonLaunch(handle: DaemonProcessHandle | null): string {
  if (handle?.adopted || handle?.inheritedSessions) {
    throw new DaemonEndpointOwnershipError(
      'A different terminal daemon was discovered during restart'
    )
  }
  if (!handle?.launchNonce || handle.mode) {
    throw new Error('Terminal daemon restart failed to launch a fresh daemon')
  }
  return handle.launchNonce
}

/** A healthy incumbent can keep serving its sessions, but cannot satisfy a fresh restart. */
export function requireDaemonLaunchNonce(
  handle: DaemonProcessHandle | null,
  current: DaemonPtyAdapter
): string {
  const nonce =
    handle?.adopted || handle?.inheritedSessions
      ? current.getDaemonIdentity()?.launchNonce
      : requireFreshDaemonLaunch(handle)
  if (!nonce) {
    throw new Error('Could not verify the terminal daemon identity')
  }
  return nonce
}

/** Reaches the daemon a restart must confirm, launching one that never started. */
export async function connectRestartTarget(
  spawner: DaemonSpawner,
  provider: DaemonProvider,
  isCanceled: () => boolean
): Promise<void> {
  if (!inventoriesCurrentDaemon(provider)) {
    spawner.resetRespawnWindow()
    spawner.resetHandle()
    await spawner.ensureRunning(undefined, null, isCanceled)
  }
  await getCurrentDaemonAdapter(provider)
    .establishLifecycleLease()
    .catch(() => {})
  releaseDaemonAdoptionLease(spawner.getHandle())
}

export function createRestartedProvider(
  currentAdapter: DaemonProvider,
  newCurrent: DaemonPtyAdapter,
  runtimeDir: string
): DaemonPtyAdapter | DaemonPtyRouter {
  // Preserve legacy adapter instances and newer-protocol holds on the new router.
  const legacyAdapters = getLegacyDaemonAdapters(currentAdapter).filter(
    (a) => !a.hasRetiredForIdle()
  )
  if (legacyAdapters.length === 0 && !isHoldingForNewerProtocolDaemon()) {
    return newCurrent
  }
  return new DaemonPtyRouter({
    current: newCurrent,
    legacy: legacyAdapters,
    onLegacyRetainedForChats: (adapter) =>
      adoptRetainedRelay(runtimeDir, getRetainedRelayClients(), adapter)
  })
}
