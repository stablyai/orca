import {
  readSettledConfirmedRunningWslDistros,
  wasWslDistroLastSeenRunningSettled,
  type WslRunningDistrosRead
} from '../../discovery/wsl-background-distro-gate'
import { wasWslDistroSeenRunningWithin } from '../../discovery/wsl-distro-seen-running'
import { WSL_UNC_RUNNING_LEASE_MS } from '../../filesystem/wsl-path-blocked-distro'
import { EXIT_SETTLE_MS } from './wsl-orcad-liveness-evidence'
import type { WslOrcadLivenessDependencies } from './wsl-orcad-liveness-state'

/**
 * The liveness supervisor's running read. An exit or re-verify always lists afresh. A heartbeat
 * first takes recent proof the distro runs: a live WSL watcher's output within the UNC lease, or,
 * only while a held watch proves orcad, a settled list naming it within that lease. Without a
 * proving watch nothing would have reported a `wsl --terminate` since that list, and the full
 * verify's identity exec would boot the distro again. Never reuses a stale "stopped".
 */
export function readWslOrcadLivenessRunning({
  distro,
  exitedAt,
  probedAfter,
  trigger,
  watchProving
}: Parameters<WslOrcadLivenessDependencies['readRunning']>[0]): Promise<WslRunningDistrosRead> {
  if (
    trigger === 'heartbeat' &&
    (wasWslDistroSeenRunningWithin(distro, WSL_UNC_RUNNING_LEASE_MS) ||
      (watchProving === true &&
        wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: WSL_UNC_RUNNING_LEASE_MS })))
  ) {
    return Promise.resolve({ status: 'confirmed', distros: [distro] })
  }
  const settled =
    exitedAt === null || exitedAt === undefined ? undefined : exitedAt + EXIT_SETTLE_MS
  return readSettledConfirmedRunningWslDistros(
    distro,
    probedAfter === undefined ? settled : Math.max(settled ?? -Infinity, probedAfter)
  )
}
