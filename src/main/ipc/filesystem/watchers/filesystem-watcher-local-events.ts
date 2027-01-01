import { statWithoutArchiveLock } from '../../../filesystem/asar-transparent-fs'
import type { Event as WatcherEvent } from '@parcel/watcher'
import type {
  FsChangeEvent,
  FsChangedPayload
} from '../../../../shared/file-watch/filesystem-change-event'
import { watchBatchFlushDelayMs } from '../../../../shared/file-watch/filesystem-watch-batch-window'
import {
  MAX_BATCHED_WATCHER_EVENTS,
  queueWatcherEvents,
  type WatcherEventBatchState
} from '../../../filesystem/local-watchers/filesystem-watcher-event-batch'
// Filter high-churn events at source; Explorer display filters only hide rows.
import { buildParcelWatcherIgnoreOptions } from '../../../filesystem/watcher-process/filesystem-watcher-ignore'
import { WATCHER_IGNORE_DIRS } from '../../../../shared/file-watch/watcher-ignore-dirs'
import { RUNTIME_FILE_WATCH_CRAWL_TIMEOUT_MS } from '../../../../shared/file-watch/runtime-file-watch-limits'
import type { WatchedRoot } from '../../../filesystem/local-watchers/watched-root'
import {
  setSharedWatcherDeliveryStallListener,
  subscribeViaWatcherProcess
} from '../../../filesystem/watcher-process/parcel-watcher-process'
import { normalizeWatcherEventPath } from '../../../filesystem/local-watchers/filesystem-watcher-paths'
import { watcherLifecycleState } from '../../../filesystem/local-watchers/filesystem-watcher-lifecycle-state'
import {
  isWatcherCrashFuseFailure,
  isWatcherSubscribeTimeoutFailure,
  isWatcherWatchLimitFailure,
  WATCHER_ROOT_DELETED
} from '../../../filesystem/watcher-process/parcel-watcher-process-failure'
import {
  noteLocalWatchErrored,
  setLocalWatcherDeliveryStalled
} from './filesystem-watcher-pause-state'
import {
  retainLocalWatcherPhysicalFailure,
  trackDetachedLocalUnsubscribe
} from './filesystem-watcher-listener-lifecycle'
import {
  cancelLocalBatchFlush,
  createDebouncedBatch
} from '../../../filesystem/local-watchers/filesystem-watcher-batch-control'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import {
  notifyLocalWatcherEvents,
  notifyLocalWatcherInterrupted
} from '../../../filesystem/local-watchers/local-watcher-event-observers'

// Why at load: this module is the only path that subscribes local roots on the shared watcher child,
// and the handlers import it lazily, so the stall listener is in place before any stall can occur.
setSharedWatcherDeliveryStallListener(setLocalWatcherDeliveryStalled)

// All local and WSL roots in main share this budget; watcher children have separate pools.
const DIRECTORY_STAT_CONCURRENCY = 8
const directoryStatSlots = new PrioritySemaphore(DIRECTORY_STAT_CONCURRENCY)

// delete→create retains both for subtree/parent refresh; create→delete cancels within the window
// unless a delete preceded that create, so the path existed before it.
function coalesceEvents(
  raw: WatcherEvent[]
): { type: 'create' | 'update' | 'delete'; path: string }[] {
  const lastByPath = new Map<string, WatcherEvent['type']>()
  const deleteBeforeCreate = new Set<string>()

  for (const evt of raw) {
    const p = normalizeWatcherEventPath(evt.path)
    const prev = lastByPath.get(p)

    if (prev) {
      if (prev === 'delete' && evt.type === 'create') {
        deleteBeforeCreate.add(p)
      }
      if (prev === 'create' && evt.type === 'delete' && !deleteBeforeCreate.has(p)) {
        lastByPath.delete(p)
        continue
      }
    }

    lastByPath.set(p, evt.type)

    // Later events can supersede delete→create; do not retain its stale delete.
    if (evt.type !== 'create' && deleteBeforeCreate.has(p)) {
      deleteBeforeCreate.delete(p)
    }
  }

  const result: { type: 'create' | 'update' | 'delete'; path: string }[] = []

  for (const p of deleteBeforeCreate) {
    result.push({ type: 'delete', path: p })
  }

  for (const [path, type] of lastByPath) {
    result.push({ type, path })
  }

  return result
}

async function tryStatIsDirectory(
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
      return (await statWithoutArchiveLock(filePath)).isDirectory()
    } finally {
      release()
    }
  } catch {
    // Failed stat leaves the renderer's conservative file-event default.
    return undefined
  }
}

/** The link was repointed, so events from the old folder would name paths that now lead elsewhere. */
function watchesFormerTarget(root: WatchedRoot): boolean {
  return root.resolvedPath !== root.watchedPath
}

function overflowPayload(root: WatchedRoot): FsChangedPayload {
  return {
    worktreePath: root.rootPath,
    events: [{ kind: 'overflow', absolutePath: root.rootPath }]
  }
}

function emitPayload(root: WatchedRoot, payload: FsChangedPayload): void {
  for (const [, wc] of root.listeners) {
    if (!wc.isDestroyed()) {
      wc.send('fs:changed', payload)
    }
  }
}

function emitOverflowPayload(root: WatchedRoot): void {
  emitPayload(root, overflowPayload(root))
}

async function flushBatch(root: WatchedRoot): Promise<void> {
  if (root.batch.cancelled) {
    return
  }
  if (root.batch.flushInFlight) {
    root.batch.flushQueued = true
    return
  }

  root.batch.flushInFlight = true
  if (root.batch.timer) {
    clearTimeout(root.batch.timer)
    root.batch.timer = null
  }
  const overflowed = root.batch.overflowed
  const rawEvents = root.batch.events
  root.batch.events = []
  root.batch.overflowed = false
  root.batch.lastFlushAt = Date.now()
  root.batch.flushing = { events: rawEvents, overflowed }

  try {
    if ((rawEvents.length === 0 && !overflowed) || root.listeners.size === 0) {
      return
    }

    if (overflowed || rawEvents.length > MAX_BATCHED_WATCHER_EVENTS) {
      // A large deletion storm needs one conservative refresh instead of per-path coalescing and stat.
      if (!root.batch.cancelled) {
        emitOverflowPayload(root)
      }
      return
    }

    const coalesced = coalesceEvents(rawEvents)

    // Bound stat concurrency so Git and persistence can still use libuv's shared pool.
    const events: FsChangeEvent[] = await mapWithConcurrency(
      coalesced,
      DIRECTORY_STAT_CONCURRENCY,
      async (evt) => {
        // Deleted paths cannot be statted; let the renderer infer from dirCache.
        const isDirectory =
          root.batch.cancelled || root.listeners.size === 0 || evt.type === 'delete'
            ? undefined
            : await tryStatIsDirectory(evt.path, root)

        return {
          kind: evt.type,
          absolutePath: evt.path,
          isDirectory
        }
      }
    )

    if (root.batch.cancelled || root.listeners.size === 0 || watchesFormerTarget(root)) {
      return
    }

    emitPayload(root, { worktreePath: root.rootPath, events })
  } finally {
    root.batch.flushing = null
    root.batch.flushInFlight = false
    if (root.batch.flushQueued) {
      root.batch.flushQueued = false
      if (
        !root.batch.cancelled &&
        // An armed flush still owns its window; draining early would split related events.
        !root.batch.timer &&
        (root.batch.events.length > 0 || root.batch.overflowed)
      ) {
        // Drain after the current payload settles to preserve event order and the storm tail.
        void flushBatch(root)
      }
    }
  }
}

/** What a listener leaving now would never receive: the queued batch and any flush still statting, without directory stats. */
export function undeliveredBatchPayload(root: WatchedRoot): FsChangedPayload | undefined {
  const { cancelled, events, overflowed, flushing } = root.batch
  if (cancelled || watchesFormerTarget(root) || (events.length === 0 && !overflowed && !flushing)) {
    return undefined
  }
  const pending: WatcherEventBatchState = {
    events: flushing ? [...flushing.events] : events,
    overflowed: overflowed || flushing?.overflowed === true
  }
  if (flushing) {
    // Why the queue's rule: past the batch cap the merged hand-over is an overflow, as a flush of it would be.
    queueWatcherEvents(pending, events)
  }
  if (pending.overflowed) {
    return overflowPayload(root)
  }
  const coalesced = coalesceEvents(pending.events)
  // Why: a create then delete of one path cancels out, leaving nothing worth a renderer pass.
  if (coalesced.length === 0) {
    return undefined
  }
  return {
    worktreePath: root.rootPath,
    events: coalesced.map(({ type, path }) => ({ kind: type, absolutePath: path }))
  }
}

export function scheduleLocalBatchFlush(root: WatchedRoot): void {
  if (root.batch.cancelled) {
    return
  }
  if (root.batch.flushInFlight) {
    root.batch.flushQueued = true
  }

  // Resetting armed timers would starve delivery under continuous writes.
  if (root.batch.timer) {
    return
  }
  // Null the fired timer so queued drain sees that the flush window closed.
  root.batch.timer = setTimeout(
    () => {
      root.batch.timer = null
      void flushBatch(root)
    },
    watchBatchFlushDelayMs(Date.now(), root.batch.lastFlushAt)
  )
}

export async function createLocalWatcher(
  rootKey: string,
  rootPath: string,
  signal?: AbortSignal,
  /** Retains installed listeners if the owner can recover from a watch failure. */
  deferWatchRetry?: (listeners: WatchedRoot['listeners'], error: Error) => boolean
): Promise<WatchedRoot> {
  const root: WatchedRoot = {
    subscription: null!,
    listeners: new Map(),
    batch: createDebouncedBatch(),
    rootPath
  }

  try {
    // Errors can precede subscribe resolution; retain cleanup evidence to retire the orphan handle.
    let errorCleanedUp = false
    let cleanedUpError: unknown

    const watcherOptions = {
      ...buildParcelWatcherIgnoreOptions(WATCHER_IGNORE_DIRS),
      // Pin Windows backend to avoid Parcel's noisy Watchman probe.
      ...(process.platform === 'win32' ? { backend: 'windows' as const } : {})
    }

    const markWatcherInterrupted = (): void => {
      notifyLocalWatcherInterrupted(root)
      root.batch.overflowed = true
      scheduleLocalBatchFlush(root)
    }

    // Isolate watcher.node teardown crashes in a child; interruptions require overflow refresh (#7547).
    root.subscription = await subscribeViaWatcherProcess(
      rootPath,
      (err, events) => {
        if (root.batch.cancelled) {
          return
        }
        if (err) {
          // Errors invalidate path precision; force a conservative renderer refresh.
          console.error(`[filesystem-watcher] error for ${rootKey}:`, err)
          notifyLocalWatcherInterrupted(root)
          emitOverflowPayload(root)
          // Retire native subscriptions that may be invalid after errors or root deletion.
          cancelLocalBatchFlush(root)
          // The error callback can precede assignment of the subscription.
          if (root.subscription) {
            retainLocalWatcherPhysicalFailure(rootKey, err)
            void trackDetachedLocalUnsubscribe(rootKey, root)
          }
          errorCleanedUp = true
          cleanedUpError = err
          const wasInstalled = watcherLifecycleState.watchedRoots.get(rootKey) === root
          watcherLifecycleState.watchedRoots.delete(rootKey)
          // An error during subscribe rejects the install, which owns its retry.
          if (wasInstalled && !deferWatchRetry?.(root.listeners, err)) {
            noteLocalWatchErrored(rootKey, root.rootPath, root.listeners)
          }
          return
        }

        notifyLocalWatcherEvents(root, events)
        if (watchesFormerTarget(root)) {
          return
        }
        queueWatcherEvents(root.batch, events)
        scheduleLocalBatchFlush(root)
      },
      watcherOptions,
      {
        delivery: { maxEventsPerBatch: MAX_BATCHED_WATCHER_EVENTS },
        onWatchRootResolved: (watchRoot) => {
          root.watchedPath = watchRoot
          root.resolvedPath = watchRoot
        },
        // A child restart or bounded-queue overflow loses path precision; both need the same conservative renderer refresh.
        onInterruption: markWatcherInterrupted,
        onOverflow: markWatcherInterrupted,
        subscribeTimeoutMs: RUNTIME_FILE_WATCH_CRAWL_TIMEOUT_MS,
        signal
      }
    )

    // subscribe resolved after error cleanup; retire its orphaned native handle.
    if (errorCleanedUp) {
      void trackDetachedLocalUnsubscribe(rootKey, root)
      // Retryable errors must keep their reason when they arrive before subscription setup finishes.
      throw isWatcherCrashFuseFailure(cleanedUpError) ||
        isWatcherWatchLimitFailure(cleanedUpError) ||
        isWatcherSubscribeTimeoutFailure(cleanedUpError) ||
        (cleanedUpError instanceof Error && cleanedUpError.message === WATCHER_ROOT_DELETED)
        ? cleanedUpError
        : new Error(`Watcher for ${rootKey} errored during subscribe`)
    }
  } catch (err) {
    // Surface synchronous subscription failures through the caller rather than crashing main. A
    // subscriber that left mid-setup (its workspace removed) cancelled it: nothing failed.
    if (!signal?.aborted) {
      console.error(`[filesystem-watcher] failed to subscribe ${rootKey}:`, err)
    }
    throw err
  }

  return root
}
