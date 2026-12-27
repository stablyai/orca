import { statWithoutArchiveLock } from '../../../filesystem/asar-transparent-fs'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { windowsFsPathAnyDriveCase } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import type { WatchedRoot } from '../../../filesystem/local-watchers/watched-root'

// All local roots in main share this budget; watcher children have separate pools.
export const DIRECTORY_STAT_CONCURRENCY = 8
const directoryStatSlots = new PrioritySemaphore(DIRECTORY_STAT_CONCURRENCY)

/** Whether a changed path is a directory, or undefined when the stat is skipped or fails. */
export async function tryStatIsDirectory(
  filePath: string,
  root: WatchedRoot
): Promise<boolean | undefined> {
  const signal = root.batch.statAbortController.signal
  try {
    const release = await directoryStatSlots.acquire(0, signal)
    try {
      // Cancellation can race with a slot grant before this continuation resumes.
      signal.throwIfAborted()
      if (root.listeners.size === 0) {
        return undefined
      }
      // A drive-mount spelling (`\\wsl.localhost\<d>\mnt\c\x`) is statted through its drive.
      return (await statWithoutArchiveLock(windowsFsPathAnyDriveCase(filePath))).isDirectory()
    } finally {
      release()
    }
  } catch {
    // Failed stat leaves the renderer's conservative file-event default.
    return undefined
  }
}
