import type { FsChangeEvent } from '#shared/file-watch/filesystem-change-event'
import {
  forgetRuntimeWatcherProcessRoot,
  subscribeViaRuntimeWatcherProcess
} from '../../../filesystem/watcher-process/parcel-watcher-process'
import type { WatcherProcessEvent } from '../../../filesystem/watcher-process/parcel-watcher-process-protocol'
import type { WatcherProcessSubscription } from '../../../filesystem/watcher-process/parcel-watcher-process-subscription'
import {
  isWatcherProcessFailure,
  type WatcherProcessFailure
} from '../../../filesystem/watcher-process/parcel-watcher-process-failure'
import { buildParcelWatcherIgnoreOptions } from '../../../filesystem/watcher-process/filesystem-watcher-ignore'
import { WATCHER_IGNORE_DIRS } from '#shared/file-watch/watcher-ignore-dirs'
import { createRuntimeRootOwnershipReleaser } from './runtime-root-watch-ownership'
import { closeRuntimeRootWatch } from './runtime-root-watch-teardown'
import { retryAfterWatchLimit } from './runtime-root-watch-limit-retry'
import {
  RUNTIME_FILE_WATCH_CRAWL_TIMEOUT_MS,
  RUNTIME_FILE_WATCH_MAX_SETUP_ATTEMPTS
} from '#shared/file-watch/runtime-file-watch-limits'
import { PromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'

const RUNTIME_FILE_WATCH_IGNORE_OPTIONS = buildParcelWatcherIgnoreOptions(WATCHER_IGNORE_DIRS)
const RUNTIME_FILE_WATCH_EVENT_LIMIT = 200

type RuntimeFileWatchSubscriber = {
  onEvents: (events: FsChangeEvent[]) => void
  onTerminalError: (error: Error) => void
}

type RuntimeRootWatch = {
  rootPath: string
  subscribers: Set<RuntimeFileWatchSubscriber>
  startWaiters: PromiseSettlementWaiters<void>
  subscription: WatcherProcessSubscription | null
  abortController: AbortController
  generation: number
  closed: boolean
  closePromise: Promise<void> | null
  terminalReleaseError: WatcherProcessFailure | null
  watchLimitFailures: number
  rewatchNow: (() => void) | null
}

// Share each root across clients; distribute roots over the crash-isolated child pool.
const runtimeRootWatches = new Map<string, RuntimeRootWatch>()
const {
  release: releaseRuntimeRootOwnership,
  releaseAfterFailure: releaseRuntimeRootAfterFailure
} = createRuntimeRootOwnershipReleaser(runtimeRootWatches, forgetRuntimeWatcherProcessRoot)

function overflowEvent(rootPath: string, resync?: true): FsChangeEvent[] {
  return [{ kind: 'overflow', absolutePath: rootPath, ...(resync && { resync }) }]
}

function mapWatcherEvents(events: readonly WatcherProcessEvent[]): FsChangeEvent[] {
  return events.map((event) => ({
    kind: event.type,
    absolutePath: event.path,
    isDirectory: event.isDirectory
  }))
}

function emitToSubscribers(root: RuntimeRootWatch, events: FsChangeEvent[]): void {
  if (root.closed) {
    return
  }
  for (const subscriber of root.subscribers) {
    subscriber.onEvents(events)
  }
}

function terminateRootWatch(root: RuntimeRootWatch, error: Error): void {
  if (root.closed) {
    return
  }
  root.closed = true
  root.generation++
  root.abortController.abort()
  releaseRuntimeRootAfterFailure(root, error)
  const subscribers = Array.from(root.subscribers)
  root.subscribers.clear()
  for (const subscriber of subscribers) {
    subscriber.onTerminalError(error)
  }
}

function closeInitialRootWatch(root: RuntimeRootWatch, error: unknown): void {
  root.closed = true
  root.generation++
  root.abortController.abort()
  releaseRuntimeRootAfterFailure(
    root,
    error instanceof Error ? error : new Error('file watcher setup failed')
  )
  root.subscribers.clear()
}

function shouldRetryWatchInstall(error: unknown): boolean {
  return (
    isWatcherProcessFailure(error) &&
    error.code !== 'entry_missing' &&
    error.code !== 'subscribe_aborted' &&
    error.code !== 'supervisor_disposed' &&
    (error.scope === 'supervisor' || error.code === 'subscribe_timeout')
  )
}

function subscribeRuntimeRootWatch(root: RuntimeRootWatch, recovering: boolean): Promise<void> {
  const generation = ++root.generation
  const emitOverflow = (resync?: true): void => {
    if (root.generation === generation) {
      emitToSubscribers(root, overflowEvent(root.rootPath, resync))
    }
  }
  return subscribeViaRuntimeWatcherProcess(
    root.rootPath,
    (err, events) => {
      if (root.generation !== generation || root.closed) {
        return
      }
      if (err) {
        console.error('[runtime-files.watch] watcher error', {
          rootPath: root.rootPath,
          error: err.message
        })
        emitOverflow()
        return
      }
      emitToSubscribers(root, mapWatcherEvents(events))
    },
    RUNTIME_FILE_WATCH_IGNORE_OPTIONS,
    {
      delivery: {
        includeDirectoryMetadata: true,
        maxEventsPerBatch: RUNTIME_FILE_WATCH_EVENT_LIMIT
      },
      onInterruption: () => emitOverflow(true),
      onOverflow: emitOverflow,
      onTerminalError: () => recoverRuntimeRootWatch(root, generation),
      // Crash-resubscribe has no transport deadline; bound it to avoid freezing the shard.
      subscribeTimeoutMs: RUNTIME_FILE_WATCH_CRAWL_TIMEOUT_MS,
      signal: root.abortController.signal
    }
  ).then(async (subscription) => {
    if (root.closed || root.generation !== generation) {
      await subscription.unsubscribe()
      return
    }
    root.subscription = subscription
    root.watchLimitFailures = 0
    // A re-list triggered at interruption can finish before the replacement starts watching.
    if (recovering) {
      emitOverflow(true)
    }
  })
}

async function installRuntimeRootWatch(root: RuntimeRootWatch, recovering: boolean): Promise<void> {
  for (let attempt = 0; attempt < RUNTIME_FILE_WATCH_MAX_SETUP_ATTEMPTS; attempt++) {
    try {
      await subscribeRuntimeRootWatch(root, recovering || attempt > 0)
      return
    } catch (error) {
      if (retryAfterWatchLimit(root, error, resubscribeRuntimeRootWatch)) {
        return
      }
      if (
        root.closed ||
        attempt + 1 >= RUNTIME_FILE_WATCH_MAX_SETUP_ATTEMPTS ||
        !shouldRetryWatchInstall(error)
      ) {
        throw error
      }
    }
  }
}

function recoverRuntimeRootWatch(root: RuntimeRootWatch, failedGeneration: number): void {
  if (root.closed || root.generation !== failedGeneration) {
    return
  }
  root.subscription = null
  emitToSubscribers(root, overflowEvent(root.rootPath))
  resubscribeRuntimeRootWatch(root)
}

function resubscribeRuntimeRootWatch(root: RuntimeRootWatch): void {
  const recovery = installRuntimeRootWatch(root, true).catch((error: unknown) => {
    if (root.closed) {
      throw error
    }
    terminateRootWatch(
      root,
      error instanceof Error ? error : new Error('file watcher recovery failed')
    )
  })
  root.startWaiters = new PromiseSettlementWaiters(recovery)
}

function createRuntimeRootWatch(rootPath: string): RuntimeRootWatch {
  const root: RuntimeRootWatch = {
    rootPath,
    subscribers: new Set(),
    startWaiters: new PromiseSettlementWaiters(Promise.resolve()),
    subscription: null,
    abortController: new AbortController(),
    generation: 0,
    closed: false,
    closePromise: null,
    terminalReleaseError: null,
    watchLimitFailures: 0,
    rewatchNow: null
  }
  runtimeRootWatches.set(rootPath, root)
  root.startWaiters = new PromiseSettlementWaiters(
    installRuntimeRootWatch(root, false).catch((error: unknown) => {
      closeInitialRootWatch(root, error)
      throw error
    })
  )
  return root
}

async function releaseRuntimeRootWatch(
  root: RuntimeRootWatch,
  subscriber: RuntimeFileWatchSubscriber
): Promise<void> {
  root.subscribers.delete(subscriber)
  if (root.closed) {
    if (root.closePromise) {
      await root.closePromise
    }
    if (root.terminalReleaseError) {
      throw root.terminalReleaseError
    }
    return
  }
  if (root.subscribers.size > 0) {
    return
  }
  await closeRuntimeRootWatchOnce(root)
}

function closeRuntimeRootWatchOnce(root: RuntimeRootWatch): Promise<void> {
  root.closePromise ??= closeRuntimeRootWatch(
    root,
    root.startWaiters.promise,
    () => releaseRuntimeRootOwnership(root),
    (error) => releaseRuntimeRootAfterFailure(root, error)
  )
  return root.closePromise
}

export async function closeFileExplorerWatcherInWatcherProcess(rootPath: string): Promise<void> {
  const root = runtimeRootWatches.get(rootPath)
  if (!root) {
    return
  }
  // Cleanup includes setup attempts that failed before publishing an unsubscribe callback.
  root.subscribers.clear()
  await closeRuntimeRootWatchOnce(root)
}

/** Children own crawl/collapse/stat work so faults and event storms cannot exhaust the serve process's libuv pool. */
export async function watchFileExplorerInWatcherProcess(
  rootPath: string,
  callback: (events: FsChangeEvent[]) => void,
  onTerminalError: (error: Error) => void = () => undefined,
  signal?: AbortSignal
): Promise<() => Promise<void>> {
  if (signal?.aborted) {
    throw createRuntimeRootAbortError()
  }
  const existingRoot = runtimeRootWatches.get(rootPath)
  if (existingRoot?.closed) {
    if (!existingRoot.closePromise) {
      throw existingRoot.terminalReleaseError ?? new Error('file watcher closed during setup')
    }
    // Join the prior generation's physical release before reusing its native root.
    await existingRoot.closePromise
    return watchFileExplorerInWatcherProcess(rootPath, callback, onTerminalError, signal)
  }
  const root = existingRoot ?? createRuntimeRootWatch(rootPath)
  const subscriber: RuntimeFileWatchSubscriber = { onEvents: callback, onTerminalError }
  root.subscribers.add(subscriber)
  // A joiner (e.g. a reconnecting client) must not inherit up to an hour of cooldown.
  root.rewatchNow?.()
  try {
    await waitForRuntimeRootStart(root, subscriber, signal)
  } catch (error) {
    // Unwatch must await native cancellation/exit so an immediate replacement can own the root.
    await releaseRuntimeRootWatch(root, subscriber)
    throw error
  }
  if (root.closed) {
    throw new Error('file watcher closed during setup')
  }

  let releasePromise: Promise<void> | undefined
  return (): Promise<void> => {
    releasePromise ??= releaseRuntimeRootWatch(root, subscriber)
    return releasePromise
  }
}

function waitForRuntimeRootStart(
  root: RuntimeRootWatch,
  subscriber: RuntimeFileWatchSubscriber,
  signal: AbortSignal | undefined
): Promise<void> {
  if (!signal) {
    return root.startWaiters.promise
  }
  if (signal.aborted) {
    root.subscribers.delete(subscriber)
    return Promise.reject(new Error('file watcher subscription aborted'))
  }
  return root.startWaiters.wait({
    signal,
    createAbortError: createRuntimeRootAbortError,
    onAbandon: () => root.subscribers.delete(subscriber)
  })
}

function createRuntimeRootAbortError(): Error {
  return new Error('file watcher subscription aborted')
}
