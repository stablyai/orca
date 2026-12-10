import {
  readSettledConfirmedRunningWslDistros,
  wasWslDistroLastSeenRunningSettled,
  type WslRunningDistrosRead
} from '../discovery/wsl-background-distro-gate'
import { wasWslDistroSeenRunningWithin } from '../discovery/wsl-distro-seen-running'
import { WSL_UNC_RUNNING_LEASE_MS } from '../filesystem/wsl-path-blocked-distro'
import { EXIT_SETTLE_MS } from './wsl-orcad-liveness-evidence'
import type { WslOrcadLivenessDependencies } from './wsl-orcad-liveness-state'

/**
 * The liveness supervisor's running read. An exit or re-verify always lists afresh. A heartbeat
 * (every 30 s while no desktop socket proves orcad, else 120 s) first takes proof the distro runs
 * that a background UNC read would also trust: a live WSL watcher's output, or a settled list
 * naming it, within the same lease. Only a positive answer is reused, never a stale "stopped".
 */
export function readWslOrcadLivenessRunning({
  distro,
  exitedAt,
  probedAfter,
  trigger
}: Parameters<WslOrcadLivenessDependencies['readRunning']>[0]): Promise<WslRunningDistrosRead> {
  if (
    trigger === 'heartbeat' &&
    (wasWslDistroSeenRunningWithin(distro, WSL_UNC_RUNNING_LEASE_MS) ||
      wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: WSL_UNC_RUNNING_LEASE_MS }))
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
