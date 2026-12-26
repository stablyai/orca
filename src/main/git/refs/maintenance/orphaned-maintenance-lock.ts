import { stat, statfs, unlink } from 'node:fs/promises'
import { uptime } from 'node:os'
import { join } from 'node:path'

/** Absorbs clock corrections made around startup. */
const BOOT_TIME_MARGIN_MS = 5 * 60_000

// ext2-4, xfs, btrfs, f2fs, zfs. Another machine or VM can hold a lock on any other filesystem.
const LINUX_LOCAL_FILESYSTEMS = new Set([0xef53, 0x58465342, 0x9123683e, 0xf2f52010, 0x2fc12fc1])

async function isOnLocalDisk(path: string, device: number): Promise<boolean> {
  if (process.platform === 'darwin') {
    // statfs has no stable type number on macOS; /private/var is always on the internal data volume.
    return (await stat('/private/var')).dev === device
  }
  return process.platform === 'linux' && LINUX_LOCAL_FILESYSTEMS.has((await statfs(path)).type)
}

/**
 * Removes a `maintenance.lock` that a crash or power loss left behind. Git never expires it, so it
 * would block all pack maintenance. Only a restart proves the owner is gone:
 * Git's optional pid file names the parent that exits when maintenance detaches.
 */
export async function reclaimOrphanedMaintenanceLock(commonDir: string): Promise<boolean> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return false
  }
  const lockPath = join(commonDir, 'objects', 'maintenance.lock')
  try {
    const found = await stat(lockPath)
    const bootedAt = Date.now() - uptime() * 1000
    if (
      found.mtimeMs >= bootedAt - BOOT_TIME_MARGIN_MS ||
      !(await isOnLocalDisk(lockPath, found.dev))
    ) {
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
