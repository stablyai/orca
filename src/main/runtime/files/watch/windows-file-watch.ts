import type { FsChangeEvent } from '../../../../shared/file-watch/filesystem-change-event'
import { PhysicalExitTracker } from '../../../../shared/process-observation/physical-exit-tracker'
import { watch as watchFs } from 'node:fs'
import { WatcherProcessFailure } from '../../../ipc/filesystem/watcher-process/parcel-watcher-process-failure'
import { watchBatchFlushDelayMs } from '../../../../shared/file-watch/filesystem-watch-batch-window'
import { watchedDirectoryDeletionCheck } from '../../../../shared/file-watch/windows-deleted-directory-watch'
import { WATCHER_IGNORE_DIRS } from '../../../../shared/file-watch/watcher-ignore-dirs'
import { errorMessage } from '../../../../shared/errors/error-message'

const ignoredWatchDirectories = new Set(WATCHER_IGNORE_DIRS)

// Whole-tree refreshes need a slower pace than precise batches.
export const WINDOWS_RUNTIME_FILE_WATCH_REFRESH_MS = 500
// Refresh isolated saves promptly after quiet periods.
export const WINDOWS_RUNTIME_FILE_WATCH_LEADING_MS = 150
export const WINDOWS_RUNTIME_FILE_WATCH_CLOSE_DEADLINE_MS = 10_000

export function watchWindowsRuntimeFileExplorer(
  rootPath: string,
  callback: (events: FsChangeEvent[]) => void,
  onTerminalError: (error: Error) => void
): () => Promise<void> {
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastEmitAt = 0
  let closeStarted = false
  const physicalClose = new PhysicalExitTracker()

  const emitOverflow = (): void => {
    timer = null
    if (disposed) {
      return
    }
    lastEmitAt = Date.now()
    callback([{ kind: 'overflow', absolutePath: rootPath }])
  }

  const scheduleOverflow = (): void => {
    if (disposed) {
      return
    }
    // Do not reset armed timers: sustained writes would starve refresh.
    if (timer) {
      return
    }
    timer = setTimeout(
      emitOverflow,
      watchBatchFlushDelayMs(
        Date.now(),
        lastEmitAt,
        WINDOWS_RUNTIME_FILE_WATCH_LEADING_MS,
        WINDOWS_RUNTIME_FILE_WATCH_REFRESH_MS
      )
    )
  }

  const isRootDeleted = watchedDirectoryDeletionCheck(rootPath)
  // Parcel's Watchman probe can crash Windows serve; use conservative overflow refreshes.
  const watcher = watchFs(rootPath, { recursive: true }, (eventType, filename) => {
    if (isRootDeleted(eventType, filename)) {
      // Node reports no error here; closing ends libuv's re-arm loop.
      watcher.close()
      onError(new Error('File watcher root was deleted'))
      return
    }
    if (typeof filename === 'string') {
      const components = filename.split(/[\\/]/)
      // Keep changes to the directory itself visible, but discard churn within excluded trees.
      for (let index = 0; index < components.length - 1; index++) {
        if (ignoredWatchDirectories.has(components[index])) {
          return
        }
      }
    }
    scheduleOverflow()
  })
  const onClose = (): void => {
    watcher.removeListener('error', onError)
    physicalClose.markExited()
  }
  const onError = (err: Error): void => {
    console.error('[runtime-files.watch] Windows watcher error', { rootPath, err })
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    watcher.removeListener('close', onClose)
    watcher.removeListener('error', onError)
    // Node drops the native handle on error without close; count that as physical exit.
    physicalClose.markExited()
    if (!disposed) {
      try {
        callback([{ kind: 'overflow', absolutePath: rootPath }])
      } finally {
        onTerminalError(err)
      }
    }
  }
  watcher.once('close', onClose)
  watcher.on('error', onError)

  return async () => {
    disposed = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!closeStarted) {
      try {
        watcher.close()
      } catch (err) {
        console.error('[runtime-files.watch] Windows watcher close error', { rootPath, err })
        throw err
      }
      closeStarted = true
    }
    try {
      await physicalClose.waitForExit(
        WINDOWS_RUNTIME_FILE_WATCH_CLOSE_DEADLINE_MS,
        () => new Error('Windows watcher did not close before deletion deadline')
      )
    } catch (error) {
      // Late close still owns directory handles; expose completion before permitting root reuse.
      throw new WatcherProcessFailure(
        errorMessage(error),
        'supervisor',
        'process_unavailable',
        physicalClose.exitedPromise
      )
    }
  }
}
