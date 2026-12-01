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
  /** The daemon the current generation authenticated as, read when the sweep started; null when none is known. */
  knownDaemonPid: number | null
  /** The same, read again when the sweep finished. */
  knownDaemonPidAtEnd: number | null
}): boolean {
  if (!args.appComplete || args.hostRowCount === 0) {
    return false
  }
  // RSS counts shared framework pages again per process; the status bar figure is footprint on macOS.
  if (args.platform === 'darwin' && args.memoryMetric !== 'footprint') {
    return false
  }
  // The daemon changed while the sweep ran (restart, new generation): the rows may mix two of them.
  if (args.knownDaemonPid !== args.knownDaemonPidAtEnd) {
    return false
  }
  // Proven absence: no authenticated daemon and no pid file. Anything else short of both naming the
  // same pid is an unresolved lifecycle (starting, restarting, file unreadable), not an absent daemon.
  return args.daemonPid === args.knownDaemonPid
}

/** The snapshot's `app.complete` and `app.sampledAt`: a reused footprint sample keeps its own, older time. */
export function orcaMemoryProvenance(
  appComplete: boolean,
  processIndex: ProcIndex,
  daemon: { pid: number | null; knownAtStart: number | null },
  now: number,
  platform: NodeJS.Platform = process.platform
): { complete: boolean; sampledAt: number } {
  return {
    complete: isOrcaMemoryComplete({
      appComplete,
      hostRowCount: processIndex.byPid.size,
      platform,
      memoryMetric: processIndex.memoryMetric,
      daemonPid: daemon.pid,
      knownDaemonPid: daemon.knownAtStart,
      knownDaemonPidAtEnd: getKnownLocalDaemonPid()
    }),
    sampledAt: Math.min(now, processIndex.footprintsSampledAt ?? now)
  }
}
