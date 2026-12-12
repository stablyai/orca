import {
  readSettledConfirmedRunningWslDistros,
  wasWslDistroLastSeenRunningSettled,
  type WslRunningDistrosRead
} from '../discovery/wsl-background-distro-gate'
import { WSL_UNC_RUNNING_LEASE_MS } from '../filesystem/wsl-path-blocked-distro'
import { EXIT_SETTLE_MS } from './wsl-orcad-liveness-evidence'
import type { WslOrcadLivenessDependencies } from './wsl-orcad-liveness-state'

/**
 * The liveness supervisor's running read. An exit or re-verify always lists afresh. A heartbeat
 * reuses a settled list naming the distro within the UNC lease, but only while a held watch proves
 * orcad. Without a proving watch nothing would have reported a `wsl --terminate` since that list,
 * and the full verify's identity exec would boot the distro again (E9). Never reuses a stale
 * "stopped".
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
    watchProving === true &&
    wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: WSL_UNC_RUNNING_LEASE_MS })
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
