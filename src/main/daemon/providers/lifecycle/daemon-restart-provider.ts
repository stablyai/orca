import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { adoptRetainedRelay } from '../routing/daemon-legacy-adapters'
import { isHoldingForNewerProtocolDaemon } from '../routing/daemon-newer-protocol-hold'
import { getLegacyDaemonAdapters, type DaemonProvider } from './daemon-provider-routing'
import { getRetainedRelayClients } from './daemon-provider-state'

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

export function createRestartedProvider(
  currentAdapter: DaemonProvider,
  newCurrent: DaemonPtyAdapter,
  runtimeDir: string
): DaemonPtyAdapter | DaemonPtyRouter {
  // Preserve legacy adapter instances and newer-protocol holds on the new router.
  const legacyAdapters = getLegacyDaemonAdapters(currentAdapter).filter(
    (legacy) => !legacy.hasRetiredForIdle()
  )
  return legacyAdapters.length > 0 || isHoldingForNewerProtocolDaemon()
    ? new DaemonPtyRouter({
        current: newCurrent,
        legacy: legacyAdapters,
        onLegacyRetainedForChats: (adapter) =>
          adoptRetainedRelay(runtimeDir, getRetainedRelayClients(), adapter)
      })
    : newCurrent
}
