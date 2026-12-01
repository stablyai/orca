import { getKnownLocalDaemonPid, getLocalDaemonPid } from './local-daemon-pid'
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
  /** The pid file, read again when the sweep finished. */
  daemonPidAtEnd: number | null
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
  // A replacement daemon can publish its pid file before the authenticated identity moves to it.
  if (args.daemonPid !== args.daemonPidAtEnd) {
    return false
  }
  // No source here proves a daemon absent: the pid file reads null when missing and when unreadable,
  // and the authenticated pid is null before init, while degraded and before authentication. So both
  // must name the same daemon; anything else is an unresolved lifecycle, reported incomplete.
  return args.daemonPid !== null && args.daemonPid === args.knownDaemonPid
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
      knownDaemonPidAtEnd: getKnownLocalDaemonPid(),
      daemonPidAtEnd: getLocalDaemonPid()
    }),
    sampledAt: Math.min(now, processIndex.footprintsSampledAt ?? now)
  }
}
