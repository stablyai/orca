import { basename, resolve } from 'node:path'
import type { subscribeViaWatcherProcess } from './watcher-process/parcel-watcher-process'
import type { WatcherProcessSubscription } from './watcher-process/parcel-watcher-process-subscription'

/** `ready` settles once the child watches, the watch failed or closed, or after READY_TIMEOUT_MS:
 *  a read after it misses no change, since a watch that lands later reports `onChange(null)`. */
export type DirectoryEntryWatch = { close: () => void; ready: Promise<void> }

// The child registers shallow watches behind any deep crawl it is running, which can take seconds.
const READY_TIMEOUT_MS = 2_000
// Past this a stalled registration fails, so callers fall back to their own retry or polling.
const STALL_TIMEOUT_MS = 30_000

// Lazy so importers don't pull the watcher child's launch graph (and its import-time probe) into theirs.
const subscribeViaWatcherChild: typeof subscribeViaWatcherProcess = async (...args) =>
  (await import('./watcher-process/parcel-watcher-process')).subscribeViaWatcherProcess(...args)

/** Watches `names` in `dir`, or any direct child, from the watcher child: on macOS a directory fs.watch
 *  on main freezes it while the system's file event service restarts, and closing one can take seconds.
 *  `onChange` gets null when events may have been missed; `onError` fires at most once, and never after
 *  close, with whether the watch had worked before (a removed `dir` ends it too). */
export function watchDirectoryEntries(
  dir: string,
  names: readonly string[] | 'any',
  onChange: (name: string | null) => void,
  onError: (wasLive: boolean) => void,
  subscribe = subscribeViaWatcherChild
): DirectoryEntryWatch {
  const root = resolve(dir)
  let closed = false
  let subscription: WatcherProcessSubscription | null = null
  let markReady!: () => void
  const ready = new Promise<void>((resolve) => (markReady = resolve))
  let late = false
  const timeout = setTimeout(() => ((late = true), markReady()), READY_TIMEOUT_MS)
  timeout.unref?.()
  const stall = setTimeout(() => fail(), STALL_TIMEOUT_MS)
  stall.unref?.()
  // Aborting drops a still-pending registration from the supervisor instead of leaving it queued.
  const abort = new AbortController()
  const close = (): void => {
    if (!closed) {
      closed = true
      clearTimeout(timeout)
      clearTimeout(stall)
      abort.abort()
      markReady()
      void subscription?.unsubscribe().catch(() => {})
    }
  }
  const fail = (): void => {
    if (!closed) {
      close()
      onError(subscription !== null)
    }
  }
  subscribe(
    dir,
    (error, events) => {
      if (error) {
        fail()
        return
      }
      for (const event of events) {
        if (!closed) {
          onChange(resolve(event.path) === root ? null : basename(event.path))
        }
      }
    },
    names === 'any' ? { mode: 'entries' } : { mode: 'shallow', include: [...names] },
    {
      onInterruption: () => !closed && onChange(null),
      onOverflow: () => !closed && onChange(null),
      signal: abort.signal
    }
  )
    .then((next) => {
      subscription = next
      if (closed) {
        void next.unsubscribe().catch(() => {})
      } else if (late) {
        // Readers went ahead before this watch was live: have them read again.
        onChange(null)
      }
    }, fail)
    .finally(() => (clearTimeout(timeout), clearTimeout(stall), markReady()))
    .catch((error: unknown) => console.warn('[directory-entry-watch] onChange threw', error))
  return { close, ready }
}
