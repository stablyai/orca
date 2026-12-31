import { isHostStoppingOrShuttingDown } from '../../../host/host-shutdown-state'
import * as listeners from '../../../providers/pty/local-provider-listeners'
import { getDaemonHistoryDirPath, getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { PREVIOUS_DAEMON_PROTOCOL_VERSIONS } from '../../protocol/daemon-protocol-version'
import { adoptRetainedRelay, createLegacyDaemonAdapters } from '../routing/daemon-legacy-adapters'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import * as routing from './daemon-provider-routing'
import * as state from './daemon-provider-state'
import { isDaemonRestartInFlight } from './daemon-restart-state'

let inFlightRescan: Promise<boolean> | null = null

/** Adds reachable older daemons the startup scan missed to the local provider; never starts or stops one. */
export function adoptUnaskedOlderDaemons(): Promise<boolean> {
  return (inFlightRescan ??= rescanOlderDaemons()
    .catch((error) => {
      console.warn('[daemon] Older daemon rescan failed:', error)
      return false
    })
    .finally(() => {
      inFlightRescan = null
    }))
}

async function rescanOlderDaemons(): Promise<boolean> {
  const installed = state.getDaemonProvider()
  // A degraded provider also routes in-process terminals, which a plain router would lose.
  if (!installed || installed instanceof DegradedDaemonPtyProvider) {
    return false
  }
  const epoch = state.getDaemonLifecycleEpoch()
  const canReplace = (): boolean =>
    state.getDaemonProvider() === installed &&
    state.getDaemonLifecycleEpoch() === epoch &&
    !isHostStoppingOrShuttingDown() &&
    !isDaemonRestartInFlight() &&
    !state.isDaemonTerminalAdmissionClosed()
  if (!canReplace()) {
    return false
  }
  const runtimeDir = getDaemonRuntimeDirPath()
  const asked = state.askedDaemonProtocols(installed)
  const found = await createLegacyDaemonAdapters(
    runtimeDir,
    // The path only: startup created the directory, and creating it again is sync I/O.
    getDaemonHistoryDirPath(),
    undefined,
    undefined,
    PREVIOUS_DAEMON_PROTOCOL_VERSIONS.filter((version) => !asked.has(version))
  )
  const versions = found.map((adapter) => `v${adapter.protocolVersion}`).join(', ')
  console.warn(`[daemon] Older daemon rescan reached: ${versions || 'none'}`)
  if (found.length === 0) {
    return false
  }
  if (!canReplace()) {
    found.forEach((adapter) => adapter.dispose())
    return false
  }
  const router = new DaemonPtyRouter({
    current: routing.getCurrentDaemonAdapter(installed),
    legacy: [...routing.getLegacyDaemonAdapters(installed), ...found],
    onLegacyRetainedForChats: (adapter) =>
      adoptRetainedRelay(runtimeDir, state.getRetainedRelayClients(), adapter)
  })
  // Without a route for every listed session, input for terminals on known older daemons would go astray.
  if (!(await router.discoverLegacySessions()) || !canReplace()) {
    const unused = router.getLegacyAdapters().filter((adapter) => found.includes(adapter))
    router.disposeRouterOnly()
    for (const adapter of routing.getAllDaemonAdapters(installed)) {
      // Read late: a restart that overlapped this scan may install its own provider.
      adapter.shareSessionListingWith(() =>
        routing.getAllDaemonAdapters(state.getDaemonProvider() ?? installed)
      )
    }
    // Unlike disconnectOnly, dispose never asks the daemon to shut down when idle.
    unused.forEach((adapter) => adapter.dispose())
    return false
  }
  // No await below: output between unbinding and rebinding would be lost.
  listeners.unbindLocalProviderListeners()
  routing.disposeProviderSubscriptionsOnly(installed)
  state.replaceDaemonProvider(router)
  listeners.rebindLocalProviderListeners()
  return true
}
