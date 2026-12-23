import { isWatcherWatchLimitFailure } from '../../../ipc/filesystem/watcher-process/parcel-watcher-process-failure'
import { crashFuseCooldownMs } from '../../../ipc/filesystem/watcher-process/supervision/parcel-watcher-crash-fuse'

type WatchLimitRetryRoot = {
  rootPath: string
  closed: boolean
  abortController: AbortController
  watchLimitFailures: number
}

/** Schedules `rewatch` if the host ran out of inotify watches. Returns at once, so workspace removal and unwatch never wait out the cooldown. */
export function retryAfterWatchLimit<T extends WatchLimitRetryRoot>(
  root: T,
  error: unknown,
  rewatch: (root: T) => void
): boolean {
  if (root.closed || !isWatcherWatchLimitFailure(error)) {
    return false
  }
  // Escalate: each retry re-crawls the root and spends the user's inotify budget.
  const cooldownMs = crashFuseCooldownMs(root.watchLimitFailures++)
  console.warn('[runtime-files.watch] inotify watch limit reached; will rewatch', {
    rootPath: root.rootPath,
    cooldownMs
  })
  const { signal } = root.abortController
  const cancel = (): void => clearTimeout(timer)
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', cancel)
    rewatch(root)
  }, cooldownMs)
  timer.unref?.()
  signal.addEventListener('abort', cancel, { once: true })
  return true
}
