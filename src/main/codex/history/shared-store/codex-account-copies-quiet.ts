import { rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// As git's automatic gc skips while its last unproductive run's log is under a day old: a home
// whose whole walk found nothing to delete is walked again only once this has passed, so copies
// kept for good (original compressed or gone, linked) stop costing a walk on every launch.
const QUIET_FOR_MS = 24 * 60 * 60 * 1000
const QUIET_FILE = '.orca-history-copies-quiet'

/** Whether the home's last walk, under a day ago, found nothing to delete. */
export function skipQuietHome(accountHome: string): boolean {
  try {
    return statSync(join(accountHome, QUIET_FILE)).mtimeMs > Date.now() - QUIET_FOR_MS
  } catch {
    return false
  }
}

/** After a walk: a complete one that found nothing marks the home quiet; finding anything clears it. */
export function noteHomeWalk(
  accountHome: string,
  walk: { complete: boolean; found: number }
): void {
  try {
    if (walk.found > 0) {
      rmSync(join(accountHome, QUIET_FILE), { force: true })
    } else if (walk.complete) {
      writeFileSync(join(accountHome, QUIET_FILE), '')
    }
  } catch {
    // Only a hint: the home is walked again.
  }
}
