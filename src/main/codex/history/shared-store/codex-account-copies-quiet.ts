import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { replaceKeptFile } from './codex-account-copies-kept'

// A home whose whole walk found nothing to delete is walked again only after 1, 2, 4... launches,
// up to this many: copies kept for good (original compressed or gone, linked) stop costing a walk
// on every launch, while one that changes is still found within a bounded number of launches.
const MAX_SKIPPED_LAUNCHES = 32
const QUIET_FILE = '.orca-history-copies-quiet.json'

type Quiet = { quietWalks: number; skipLeft: number }

function readQuiet(accountHome: string): Quiet {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(accountHome, QUIET_FILE), 'utf8'))
    if (
      parsed &&
      typeof parsed === 'object' &&
      'quietWalks' in parsed &&
      'skipLeft' in parsed &&
      typeof parsed.quietWalks === 'number' &&
      typeof parsed.skipLeft === 'number'
    ) {
      return { quietWalks: parsed.quietWalks, skipLeft: parsed.skipLeft }
    }
  } catch {
    // Missing or torn: the home is walked.
  }
  return { quietWalks: 0, skipLeft: 0 }
}

/** Whether this launch skips the home's walk, counting the skip. */
export function skipQuietHome(accountHome: string): boolean {
  const quiet = readQuiet(accountHome)
  if (quiet.skipLeft <= 0) {
    return false
  }
  replaceKeptFile(join(accountHome, QUIET_FILE), { ...quiet, skipLeft: quiet.skipLeft - 1 })
  return true
}

/** After a walk: a complete one that found nothing to delete backs the home off further. */
export function noteHomeWalk(
  accountHome: string,
  walk: { complete: boolean; found: number }
): void {
  if (walk.found > 0) {
    rmSync(join(accountHome, QUIET_FILE), { force: true })
  } else if (walk.complete) {
    const { quietWalks } = readQuiet(accountHome)
    replaceKeptFile(join(accountHome, QUIET_FILE), {
      quietWalks: quietWalks + 1,
      skipLeft: Math.min(2 ** quietWalks, MAX_SKIPPED_LAUNCHES)
    })
  }
}
