import { stat, unlink } from 'node:fs/promises'
import { uptime } from 'node:os'
import { join } from 'node:path'

/** Absorbs clock corrections made around startup. */
const BOOT_TIME_MARGIN_MS = 5 * 60_000

/**
 * Removes a `maintenance.lock` that a crash or power loss left behind. Git never expires it, so it
 * would block all pack maintenance. Only a restart proves the owner is gone:
 * Git's optional pid file names the parent that exits when maintenance detaches.
 * macOS only: a paused Linux VM or WSL distro resumes with a clock jump that makes live locks look older than boot.
 */
export async function reclaimOrphanedMaintenanceLock(commonDir: string): Promise<boolean> {
  // Clock first: a pause before the uptime read then makes boot look earlier, which keeps the lock.
  const now = Date.now()
  const uptimeMs = uptime() * 1000
  if (process.platform !== 'darwin' || uptimeMs <= 0) {
    return false
  }
  const bootedAt = now - uptimeMs
  const lockPath = join(commonDir, 'objects', 'maintenance.lock')
  try {
    const found = await stat(lockPath)
    if (found.mtimeMs >= bootedAt - BOOT_TIME_MARGIN_MS) {
      return false
    }
    // /private/var is always on the internal data volume; another computer can hold a lock on a shared one.
    if ((await stat('/private/var')).dev !== found.dev) {
      return false
    }
    const current = await stat(lockPath)
    if (current.ino !== found.ino || current.mtimeMs !== found.mtimeMs) {
      return false
    }
    await unlink(lockPath)
    return true
  } catch {
    return false
  }
}
