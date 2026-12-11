import { statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Event as ParcelWatcherEvent } from '@parcel/watcher'
import { WATCHER_ROOT_DELETED } from '../parcel-watcher-process-failure'
import type { ShallowWatcherSubscription } from './parcel-watcher-shallow-subscription'
import { watchFileAcrossReplacement, type RebindingFileWatch } from './rebinding-file-watch'

// Rebind missed replacements; Git metadata polling provides the shorter staleness backstop.
const REBIND_SWEEP_INTERVAL_MS = 30_000
// Sibling file writes trigger immediate refreshAll(true); this timer is only an idle backstop for missing paths.
export const MISSING_FILE_SWEEP_INTERVAL_MS = 10_000

/** Watch files individually on macOS to avoid recursive .git object/ref/worktree churn. */
export function startShallowFileWatcher(
  rootPath: string,
  relativePaths: readonly string[],
  onEvents: (events: ParcelWatcherEvent[]) => void,
  onError: (error: Error) => void
): ShallowWatcherSubscription {
  let disposed = false
  let reportedError = false
  const reportError = (error: unknown): void => {
    if (disposed || reportedError) {
      return
    }
    reportedError = true
    onError(error instanceof Error ? error : new Error(String(error)))
  }

  try {
    if (!statSync(rootPath).isDirectory()) {
      throw new Error(`Shallow watcher root is not a directory: ${rootPath}`)
    }
  } catch (error) {
    reportError(error)
  }

  const emitChange = (type: 'create' | 'update' | 'delete', path: string): void => {
    if (!disposed) {
      onEvents([{ type, path }])
    }
  }

  const watches = new Map<string, RebindingFileWatch>()
  const refreshAll = (onlyUnbound: boolean): void => {
    for (const fileWatch of watches.values()) {
      if (!onlyUnbound || !fileWatch.isBound()) {
        void fileWatch.refresh()
      }
    }
  }

  const paths = new Set(
    relativePaths
      .map((relativePath) =>
        relativePath.split(process.platform === 'win32' ? /[\\/]+/ : /\/+/).filter(Boolean)
      )
      .filter((parts) => parts.length > 0)
      .map((parts) => join(rootPath, ...parts))
  )
  for (const path of paths) {
    watches.set(
      path,
      watchFileAcrossReplacement(
        path,
        (type) => {
          emitChange(type, path)
          // Git writes sibling metadata together; use the event to discover newly created files.
          refreshAll(true)
        },
        reportError
      )
    )
  }

  const hasUnboundWatches = (): boolean => {
    for (const fileWatch of watches.values()) {
      if (!fileWatch.isBound()) {
        return true
      }
    }
    return false
  }

  let rootCheckInFlight: Promise<boolean> | null = null
  const checkRootExists = (): Promise<boolean> => {
    if (rootCheckInFlight) {
      return rootCheckInFlight
    }
    rootCheckInFlight = stat(rootPath)
      .then((stats) => {
        if (stats.isDirectory()) {
          return true
        }
        reportError(new Error(WATCHER_ROOT_DELETED))
        return false
      })
      .catch((error: unknown) => {
        const code =
          typeof error === 'object' && error !== null && 'code' in error ? error.code : null
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          reportError(new Error(WATCHER_ROOT_DELETED))
          return false
        }
        return true
      })
      .finally(() => {
        rootCheckInFlight = null
      })
    return rootCheckInFlight
  }

  const sweepTimer = setInterval(() => {
    if (disposed) {
      return
    }
    void checkRootExists().then((exists) => {
      if (!disposed && exists) {
        refreshAll(false)
      }
    })
  }, REBIND_SWEEP_INTERVAL_MS)
  sweepTimer.unref?.()
  const missingFileTimer = setInterval(() => {
    if (disposed || !hasUnboundWatches()) {
      return
    }
    void checkRootExists().then((exists) => {
      if (!disposed && exists) {
        refreshAll(true)
      }
    })
  }, MISSING_FILE_SWEEP_INTERVAL_MS)
  missingFileTimer.unref?.()

  return {
    unsubscribe: async () => {
      disposed = true
      clearInterval(sweepTimer)
      clearInterval(missingFileTimer)
      await Promise.all([...watches.values()].map((fileWatch) => fileWatch.close()))
    }
  }
}
