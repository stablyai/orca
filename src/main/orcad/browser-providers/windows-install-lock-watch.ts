import { watch } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { watchedDirectoryDeletionCheck } from '../../../shared/file-watch/windows-deleted-directory-watch'

export async function watchWindowsInstallLock(
  lockPath: string,
  onChange: () => void,
  onError: () => void
): Promise<(() => void) | null> {
  const dir = dirname(lockPath)
  const lockName = basename(lockPath).toLowerCase()
  try {
    await mkdir(dir, { recursive: true })
    const isDirDeleted = watchedDirectoryDeletionCheck(dir)
    const watcher = watch(dir, { persistent: false }, (event, filename) => {
      if (isDirDeleted(event, filename)) {
        // Closing ends libuv's re-arm loop; the caller falls back to polling.
        fail()
        return
      }
      if (!filename || String(filename).toLowerCase() === lockName) {
        onChange()
      }
    })
    const fail = (): void => {
      watcher.close()
      onError()
    }
    watcher.on('error', fail)
    return () => watcher.close()
  } catch {
    return null
  }
}
