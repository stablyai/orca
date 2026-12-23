import { realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import {
  watchDirectoryEntries,
  type DirectoryEntryWatch
} from '../filesystem/directory-entry-watch'

const RETRY_MS = 60_000

export type SettingsFileWatch = { close: () => void }

/** Watches the folders holding the file and its link target, so replacing either is noticed. */
export function watchSettingsFile(path: string, onChange: () => void): SettingsFileWatch {
  let closed = false
  let linkWatch: DirectoryEntryWatch | null = null
  let targetWatch: DirectoryEntryWatch | null = null
  let watchedTarget: string | null = null
  const retries = new Set<ReturnType<typeof setTimeout>>()

  const retry = (run: () => void): void => {
    const timer = setTimeout(() => {
      retries.delete(timer)
      if (!closed) {
        run()
        onChange()
      }
    }, RETRY_MS)
    timer.unref?.()
    retries.add(timer)
  }

  const followTarget = async (): Promise<void> => {
    const target = await realpath(path).catch(() => null)
    if (closed || target === watchedTarget) {
      return
    }
    targetWatch?.close()
    targetWatch = null
    watchedTarget = target
    if (target !== null && target !== path) {
      targetWatch = watchDirectoryEntries(dirname(target), [basename(target)], onChange, () => {
        watchedTarget = null
        retry(() => void followTarget())
      })
    }
  }

  const watchLink = (): void => {
    linkWatch = watchDirectoryEntries(
      dirname(path),
      [basename(path)],
      () => {
        void followTarget().then(onChange)
      },
      () => retry(watchLink)
    )
  }

  watchLink()
  void followTarget()
  return {
    close: () => {
      closed = true
      retries.forEach(clearTimeout)
      linkWatch?.close()
      targetWatch?.close()
    }
  }
}
