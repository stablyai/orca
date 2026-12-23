import { realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import {
  watchDirectoryEntries,
  type DirectoryEntryWatch
} from '../filesystem/directory-entry-watch'

const RETRY_MS = 60_000

/** After `ready`, a read misses no later change. */
export type SettingsFileWatch = { close: () => void; ready: Promise<void> }

/** Watches the folders holding the file and its link target, so replacing either is noticed. */
export function watchSettingsFile(path: string, onChange: () => void): SettingsFileWatch {
  let closed = false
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
      targetWatch = watchDirectoryEntries(dirname(target), [basename(target)], changed, () => {
        watchedTarget = null
        retry(() => void followTarget())
      })
      await targetWatch.ready
    }
  }

  // Either file can become a link to somewhere else.
  function changed(): void {
    void followTarget().then(onChange)
  }

  const watchLink = (): DirectoryEntryWatch =>
    watchDirectoryEntries(dirname(path), [basename(path)], changed, () =>
      retry(() => (linkWatch = watchLink()))
    )

  let linkWatch = watchLink()
  const ready = Promise.all([linkWatch.ready, followTarget()]).then(() => {})
  return {
    ready,
    close: () => {
      closed = true
      retries.forEach(clearTimeout)
      linkWatch.close()
      targetWatch?.close()
    }
  }
}
