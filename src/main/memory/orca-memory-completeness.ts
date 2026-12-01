import { getKnownLocalDaemonPid } from './local-daemon-pid'
import type { ProcIndex } from './process-index'

/**
 * Whether a sweep's Orca figure is complete enough for the status bar: every Orca process and the
 * daemon had a host reading (appComplete), the sweep read any host rows at all, macOS used
 * footprints rather than RSS, and the daemon's identity resolved.
 */
export function isOrcaMemoryComplete(args: {
  appComplete: boolean
  hostRowCount: number
  platform: NodeJS.Platform
  memoryMetric: string
  /** From the pid file; null when there is none or it can't be read. */
  daemonPid: number | null
  /** The daemon the current generation authenticated as; null when none is known. */
  knownDaemonPid: number | null
}): boolean {
  if (!args.appComplete || args.hostRowCount === 0) {
    return false
  }
  // RSS counts shared framework pages again per process; the status bar figure is footprint on macOS.
  if (args.platform === 'darwin' && args.memoryMetric !== 'footprint') {
    return false
  }
  // Both null: no daemon. A known daemon the pid file doesn't name (missing, unreadable, or a
  // restart in progress) is an unresolved identity, not an absent daemon.
  return args.knownDaemonPid === null || args.daemonPid === args.knownDaemonPid
}

/** The snapshot's `app.complete` and `app.sampledAt`: a reused footprint sample keeps its own, older time. */
export function orcaMemoryProvenance(
  appComplete: boolean,
  processIndex: ProcIndex,
  daemonPid: number | null,
  now: number,
  platform: NodeJS.Platform = process.platform
): { complete: boolean; sampledAt: number } {
  return {
    complete: isOrcaMemoryComplete({
      appComplete,
      hostRowCount: processIndex.byPid.size,
      platform,
      memoryMetric: processIndex.memoryMetric,
      daemonPid,
      knownDaemonPid: getKnownLocalDaemonPid()
    }),
    sampledAt: Math.min(now, processIndex.footprintsSampledAt ?? now)
  }
}
