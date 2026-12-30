import { join } from 'node:path'
import { replaceSidecarFile, sidecarStats, unlinkSidecarFile } from './codex-account-copies-sidecar'

// As git's automatic gc skips while its last unproductive run's log is under a day old: a home
// whose whole walk found nothing to delete is walked again only once this has passed, so copies
// kept for good (original compressed or gone, linked) stop costing a walk on every launch.
const QUIET_FOR_MS = 24 * 60 * 60 * 1000
const QUIET_FILE = '.orca-history-copies-quiet'

/** Whether the home's last walk, under a day ago, found nothing to delete. */
export function skipQuietHome(accountHome: string): boolean {
  const stats = sidecarStats(join(accountHome, QUIET_FILE))
  return stats !== null && Number(stats.mtimeMs) > Date.now() - QUIET_FOR_MS
}

/** After a walk: a complete one that found nothing marks the home quiet; finding anything clears it. */
export function noteHomeWalk(
  accountHome: string,
  walk: { complete: boolean; found: number }
): void {
  const quietPath = join(accountHome, QUIET_FILE)
  if (walk.found > 0) {
    unlinkSidecarFile(quietPath)
  } else if (walk.complete) {
    replaceSidecarFile(quietPath, '')
  }
}
