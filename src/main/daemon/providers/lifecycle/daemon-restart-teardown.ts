import { HOST_LOST_EXIT_CAUSE } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { safeCallback } from '../../launch/daemon-cleanup-probes'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { adoptRetainedRelay } from '../routing/daemon-legacy-adapters'
import { isHoldingForNewerProtocolDaemon } from '../routing/daemon-newer-protocol-hold'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { getLegacyDaemonAdapters, type DaemonProvider } from './daemon-provider-routing'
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
  if (
    !sameHost(params.currentOnly.getDaemonIdentity()) ||
    !sameHost(params.currentOnly.getLastAuthenticatedDaemonIdentity?.())
  ) {
    return
  }
  const { currentAdapter } = params
  const restartExit = { replacedByRestart: true as const, cause: HOST_LOST_EXIT_CAUSE }
  safeCallback(() => params.currentOnly.fanoutSyntheticExits(-1, restartExit))
  if (currentAdapter instanceof DegradedDaemonPtyProvider) {
    safeCallback(() => currentAdapter.fanoutCurrentDaemonSyntheticExits(-1, restartExit))
  }
  if (sameHost(params.primaryRelayHost?.getDaemonIdentity?.())) {
    safeCallback(() => params.endRelays(params.primaryRelayHost))
  }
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
