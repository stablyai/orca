import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  reconcileTerminalDaemonExits,
  stopLocalTerminalDaemons
} from '../../launch/local-terminal-daemon-stop'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { getAllDaemonAdapters } from './daemon-provider-routing'
import { getDaemonProvider, shutdownDaemon } from './daemon-provider-state'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { OPERATOR_CLOSE_EXIT_CAUSE } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

function notifyStoppedDaemonPanes(protocol: number, identity: DaemonEndpointIdentity): void {
  const provider = getDaemonProvider()
  const exit = { cause: OPERATOR_CLOSE_EXIT_CAUSE }
  if (!provider) {
    return
  }
  // Only the panes of the authenticated generation being stopped get operator-close exits.
  for (const adapter of getAllDaemonAdapters(provider)) {
    const owner = adapter.getLastAuthenticatedDaemonIdentity()
    if (adapter.protocolVersion !== protocol || !owner || !sameEndpointIdentity(owner, identity)) {
      continue
    }
    adapter.fanoutSyntheticExits(0, exit)
    if (provider instanceof DegradedDaemonPtyProvider && adapter === provider.getCurrentAdapter()) {
      provider.fanoutCurrentDaemonSyntheticExits(0, exit)
    }
  }
}

export function reconcileUninstallDaemonExits(
  approvedTargets: readonly string[],
  nextTargets: readonly string[]
): Promise<void> {
  return reconcileTerminalDaemonExits(approvedTargets, nextTargets, notifyStoppedDaemonPanes)
}

export async function stopTerminalDaemonsForUninstall(
  userDataPath: string,
  approvedTargets: readonly string[],
  pendingExits: Set<string>
): Promise<void> {
  await stopLocalTerminalDaemons(
    userDataPath,
    approvedTargets,
    notifyStoppedDaemonPanes,
    pendingExits
  )
  await shutdownDaemon('release-after-uninstall')
}
