import { basename } from 'node:path'
import type { subscribeViaWatcherProcess } from '../ipc/filesystem/watcher-process/parcel-watcher-process'
import type { WatcherProcessSubscription } from '../ipc/filesystem/watcher-process/parcel-watcher-process-subscription'

/** `ready` settles once the child watches, or the watch failed: a read after it misses no change. */
export type DirectoryEntryWatch = { close: () => void; ready: Promise<void> }

// Lazy so importers don't pull the watcher child's launch graph (and its import-time probe) into theirs.
const subscribeViaWatcherChild: typeof subscribeViaWatcherProcess = async (...args) =>
  (
    await import('../ipc/filesystem/watcher-process/parcel-watcher-process')
  ).subscribeViaWatcherProcess(...args)

/** Watches `names` in `dir` from the watcher child: on macOS, closing a directory fs.watch on main
 *  blocks until libuv re-registers its shared FSEvents stream, which can take seconds. `onChange`
 *  gets null when events may have been missed; `onError` fires at most once, and never after close. */
export function watchDirectoryEntries(
  dir: string,
  names: readonly string[],
  onChange: (name: string | null) => void,
  onError: () => void,
  subscribe = subscribeViaWatcherChild
): DirectoryEntryWatch {
  let closed = false
  let subscription: WatcherProcessSubscription | null = null
  const close = (): void => {
    if (!closed) {
      closed = true
      void subscription?.unsubscribe().catch(() => {})
    }
  }
  const fail = (): void => {
    if (!closed) {
      close()
      onError()
    }
  }
  const ready = subscribe(
    dir,
    (error, events) => {
      if (error) {
        fail()
        return
      }
      for (const event of events) {
        if (!closed) {
          onChange(basename(event.path))
        }
      }
    },
    { mode: 'shallow', include: [...names] },
    { onInterruption: () => !closed && onChange(null) }
  ).then((next) => {
    subscription = next
    if (closed) {
      void next.unsubscribe().catch(() => {})
    }
  }, fail)
  return { close, ready }
}
