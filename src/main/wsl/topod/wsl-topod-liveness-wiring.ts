/** C7 supplies visible demand; these production probes serve the WSL liveness supervisor. */
import {
  probeThenWatchWslTopodBridges,
  type WslTopodBridgeActivity
} from './wsl-topod-bridge-activity'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import {
  type TopodTerminalCensus,
  UNVERIFIABLE_TOPOD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/topod-lifecycle/topod-terminal-census'
import { requestTopodTerminalCensus } from '../../managed-server/lifecycle/topod-terminal-census-client'
import { subscribeSystemPowerLifecycle } from '../../power/system-power-lifecycle'
import {
  deferUntilWslDistroRunning,
  readSettledConfirmedRunningWslDistros
} from '../discovery/wsl-background-distro-gate'
import { readWslTopodLivenessRunning } from './wsl-topod-liveness-running-read'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { readWslGuestIdentity } from '../execution/wsl-guest-process-identity'
import type { WslTopodConnection } from './wsl-topod-connection-types'
import type { WslTopodConnectionManager } from './wsl-topod-connection'
import { defaultWslTopodEnvironmentId } from './wsl-topod-deploy'
import { requireConfirmedRunning } from './wsl-topod-connection-errors'
import { WslTopodLivenessSupervisor } from './wsl-topod-liveness-supervisor'
import { withStopFencedWslLivenessTransport } from './wsl-topod-liveness-transport'
import { assertBackgroundStillRunning } from './wsl-topod-background-stop-fences'
import { openWslTopodWatch, unverifiableWslTopodWatch } from './wsl-topod-watch'
import { isWslHostIdleStopped } from '../host-lifecycle/wsl-host-idle-stop'

function targetFor(distro: string, environmentId = defaultWslTopodEnvironmentId(distro)) {
  return { kind: 'wsl' as const, id: environmentId, distro, label: distro }
}

/** Every session counts (activation time 0): liveness asks how many survived, not how new. */
function collectWslTopodCensus(connection: WslTopodConnection): Promise<TopodTerminalCensus> {
  const offer = parsePairingCode(connection.pairingOffer)
  return offer
    ? requestTopodTerminalCensus(pairedRuntimeConnectionFromOffer(offer), 0)
    : Promise.resolve(UNVERIFIABLE_TOPOD_TERMINAL_CENSUS)
}

export function createWslTopodLivenessSupervisor(options: {
  manager: WslTopodConnectionManager
  bridgeActivity: WslTopodBridgeActivity
  holder: WslDistroHolder
  hasUserVisibleWork: (distro: string) => boolean | Promise<boolean>
}): WslTopodLivenessSupervisor {
  return new WslTopodLivenessSupervisor({
    manager: options.manager,
    readRunning: readWslTopodLivenessRunning,
    readIdentity: (distro, topodPid) =>
      withStopFencedWslLivenessTransport(
        targetFor(distro),
        (transport) => readWslGuestIdentity(transport, topodPid),
        () => null
      ),
    openWatch: (connection) =>
      probeThenWatchWslTopodBridges(
        () =>
          withStopFencedWslLivenessTransport(
            targetFor(connection.distro, connection.environmentId),
            (transport) => openWslTopodWatch(transport, connection.remotePort),
            unverifiableWslTopodWatch
          ),
        options.bridgeActivity,
        connection.environmentId
      ),
    collectCensus: collectWslTopodCensus,
    hasUserVisibleWork: options.hasUserVisibleWork,
    // Registered hosts use the default id; the idle-stop close lands before the exit's settle ends.
    wasIdleStopped: (distro) => isWslHostIdleStopped(defaultWslTopodEnvironmentId(distro)),
    deferUntilRunning: deferUntilWslDistroRunning,
    requireRunning: async (distro) =>
      requireConfirmedRunning(await readSettledConfirmedRunningWslDistros(distro), distro),
    assertStillRunning: assertBackgroundStillRunning,
    // Liveness is background work: the holder may re-spawn only into a distro that runs (E9).
    ensureHolder: (distro) =>
      options.holder.ensureHeld(distro, {
        requireRunning: async () =>
          requireConfirmedRunning(await readSettledConfirmedRunningWslDistros(distro), distro)
      }),
    subscribePower: subscribeSystemPowerLifecycle
  })
}
