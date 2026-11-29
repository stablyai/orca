import { mkdir, realpath, rmdir, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'

async function realpathOrSelf(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return path
  }
}

/** The two mkdir locks Claude Code takes while it refreshes a folder's login. */
export async function claudeRefreshLockPaths(home: string): Promise<string[]> {
  return [join(home, '.oauth_refresh.lock'), `${await realpathOrSelf(home)}.lock`]
}

export async function claudeFileLockPath(file: string): Promise<string> {
  return `${await realpathOrSelf(file)}.lock`
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A refresh holds the lock for seconds, and proper-lockfile holders also touch it every few
 * seconds, so a lock untouched this long was left by a holder that quit.
 */
export const ABANDONED_LOCK_MS = 5 * 60_000

/**
 * Whether the lock at `path` was left by a holder that quit. Orca never removes one: no move or
 * remove can tell it apart from a lock another process takes over at the same moment, so it waits
 * for Claude Code to take it over the next time it refreshes in that folder.
 */
async function isAbandoned(path: string, now: number): Promise<boolean> {
  try {
    return now - (await stat(path)).mtimeMs >= ABANDONED_LOCK_MS
  } catch {
    return false
  }
}

/** Takes every lock or none, and never removes another holder's lock. */
export class RotationDirLock {
  private held: string[] = []

  constructor(
    private readonly paths: string[],
    private readonly sleep: (ms: number) => Promise<void> = defaultSleep
  ) {}

  async acquire(waitMs: number): Promise<boolean> {
    const end = Date.now() + waitMs
    for (;;) {
      const got: string[] = []
      let blocked: string | undefined
      for (const path of this.paths) {
        try {
          await mkdir(path)
          got.push(path)
        } catch {
          blocked = path
          break
        }
      }
      if (got.length === this.paths.length) {
        this.held = got
        return true
      }
      for (const path of got.toReversed()) {
        await tryRemoveDir(path)
      }
      // Waiting can't free an abandoned lock, so the caller tries again on a later cycle.
      if (Date.now() >= end || (blocked && (await isAbandoned(blocked, Date.now())))) {
        return false
      }
      await this.sleep(400 + Math.random() * 400)
    }
  }

  /** Lockfile readers treat an old lock as abandoned, so refresh it between writes. */
  async touch(): Promise<void> {
    const now = new Date()
    for (const path of this.held) {
      try {
        await utimes(path, now, now)
      } catch {
        // A missing lock cannot be refreshed; release still skips it.
      }
    }
  }

  async release(): Promise<void> {
    const held = this.held
    this.held = []
    for (const path of held.toReversed()) {
      await tryRemoveDir(path)
    }
  }
}

async function tryRemoveDir(path: string): Promise<void> {
  try {
    await rmdir(path)
  } catch {
    // Already gone.
  }
}
