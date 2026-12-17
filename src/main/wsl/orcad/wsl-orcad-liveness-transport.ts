/**
 * Liveness reads (identity, watch probe) are background work on a distro last seen running. A
 * stop heard while one runs fences its wsl.exe spawns, so a fallback started after a terminate
 * (an identity read whose loop self-test was cut off) cannot boot the distro again (E9).
 */
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import {
  readSettledConfirmedRunningWslDistros,
  wasWslDistroLastSeenRunningSettled,
  wasWslDistroWokenSinceLastStop
} from '../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { fenceTransportOnStop, openWslConnectStopFence } from './wsl-orcad-connect-stop-fence'
import { createWslOrcadHostTransport, type WslOrcadHostTransport } from './wsl-orcad-host-transport'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import { confirmsRunning } from './wsl-orcad-liveness-evidence'

/**
 * Whether `distro` runs past every stop heard so far, without a wsl.exe that could start it: a
 * wake since the last stop (a user's reconnect just started it), the last running list when it
 * began after every stop settled, else a settled list read.
 */
async function provenRunningPastStops(distro: string): Promise<boolean> {
  return (
    wasWslDistroWokenSinceLastStop(distro) ||
    wasWslDistroLastSeenRunningSettled(distro) ||
    confirmsRunning(await readSettledConfirmedRunningWslDistros(distro), wslDistroHolderKey(distro))
  )
}

/** `refused` answers for a read the fence or the running re-check turned away. */
export async function withStopFencedWslLivenessTransport<T>(
  target: WslOrcadHostTarget,
  read: (transport: OrcadHostTransport) => Promise<T>,
  refused: () => T,
  createTransport: (target: WslOrcadHostTarget) => WslOrcadHostTransport = (next) =>
    createWslOrcadHostTransport({ target: next })
): Promise<T> {
  const fence = openWslConnectStopFence(target.distro)
  try {
    // The supervisor's running read came before this fence opened; a stop heard in between needs a
    // fresh proof, as a no-boot connect re-checks running after opening its fence.
    if (!(await provenRunningPastStops(target.distro))) {
      return refused()
    }
    const transport = createTransport(target)
    try {
      return await read(fenceTransportOnStop(transport, fence))
    } finally {
      // Idle loops end now rather than on their idle timer; a busy one (a held channel) stays.
      transport.dispose()
    }
  } finally {
    fence.dispose()
  }
}
