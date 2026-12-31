/**
 * Liveness reads (identity, watch probe) are background work on a distro last seen running. Each
 * re-proves it runs past any stop heard since the supervisor's running read, then makes its one
 * wsl.exe under a stop fence, so a terminate heard meanwhile cannot have it boot the distro.
 */
import type { OrcadHostTransport } from '../../../managed-server/install/orcad-host-transport'
import {
  readSettledConfirmedRunningWslDistros,
  wasWslDistroLastSeenRunningSettled,
  wasWslDistroStartedByActSince,
  wasWslDistroStartedByActSinceLastStop
} from '../../discovery/wsl-background-distro-gate'
import { wasWslDistroSeenRunningWithin } from '../../discovery/wsl-distro-seen-running'
import { WSL_UNC_RUNNING_LEASE_MS } from '../../filesystem/wsl-path-blocked-distro'
import { isWslUserActFor } from '../../discovery/wsl-user-act-scope'
import { wslDistroHolderKey } from '../../discovery/wsl-distro-holder-record'
import {
  fenceTransportOnStop,
  openWslConnectStopFence
} from '../connection/wsl-orcad-connect-stop-fence'
import {
  assertRunningPastUnaskedDeaths,
  gateTransportOnBackgroundStops
} from '../wsl-orcad-background-stop-fences'
import { isNoBootRefusal } from '../connection/wsl-orcad-connection-errors'
import {
  createWslOrcadHostTransport,
  type WslOrcadHostTransport,
  type WslOrcadHostTransportOptions
} from '../wsl-orcad-host-transport'
import type { WslOrcadHostTarget } from '../wsl-orcad-host-target'
import { confirmsRunning } from './wsl-orcad-liveness-evidence'

// Long enough for the supervisor's own list, read just before, to cover its identity read and probe.
const RECENT_PROOF_MS = 5_000

/**
 * Whether `distro` may be read past every stop heard so far, without a wsl.exe that could start
 * it: inside a user act on it (which may start it anyway), after a succeeded user act begun since
 * the last stop (a reconnect that started it), from output of a process in it or the last list, else
 * from a settled list read. Every proof must be recent: nothing reports a stop from outside Orca.
 */
async function provenRunningPastStops(distro: string): Promise<boolean> {
  const now = performance.now()
  return (
    isWslUserActFor(distro) ||
    (wasWslDistroStartedByActSinceLastStop(distro) &&
      wasWslDistroStartedByActSince(distro, now - WSL_UNC_RUNNING_LEASE_MS)) ||
    wasWslDistroSeenRunningWithin(distro, RECENT_PROOF_MS) ||
    wasWslDistroLastSeenRunningSettled(distro, { answeredWithinMs: RECENT_PROOF_MS }) ||
    confirmsRunning(
      await readSettledConfirmedRunningWslDistros(distro, now - RECENT_PROOF_MS),
      wslDistroHolderKey(distro)
    )
  )
}

/** `refused` answers for a read the fence or the running re-check turned away. */
export async function withStopFencedWslLivenessTransport<T>(
  target: WslOrcadHostTarget,
  read: (transport: OrcadHostTransport) => Promise<T>,
  refused: () => T,
  createTransport: (
    options: WslOrcadHostTransportOptions
  ) => WslOrcadHostTransport = createWslOrcadHostTransport
): Promise<T> {
  const fence = openWslConnectStopFence(target.distro)
  try {
    // The supervisor's running read came before this fence opened; a stop heard in between needs a
    // fresh proof, as a no-boot connect re-checks running after opening its fence.
    if (!(await provenRunningPastStops(target.distro))) {
      return refused()
    }
    // A wsl.exe that died unasked under a since-released background fence may be a terminate whose
    // note hasn't landed: no stop is heard yet, so the proof above passes on the old running list.
    try {
      await assertRunningPastUnaskedDeaths(target.distro)
    } catch (error) {
      if (isNoBootRefusal(error)) {
        return refused()
      }
      throw error
    }
    // No command loop: a per-read transport never reuses one, so a loop would only add a second
    // wsl.exe (and a self-test whose fallback races a terminate). One wsl.exe, after the checks.
    const transport = createTransport({ target, commandLoops: false })
    try {
      // Inside a background sequence (recovery's arm) it also honors that sequence's held fences:
      // a read `wsl --terminate` killed returns before its stop note, so the next one proves it runs.
      return await read(
        gateTransportOnBackgroundStops(fenceTransportOnStop(transport, fence), target.distro)
      )
    } finally {
      // Ends nothing a caller still holds: a watch's bridge channel is its own wsl.exe.
      transport.dispose()
    }
  } finally {
    fence.dispose()
  }
}
