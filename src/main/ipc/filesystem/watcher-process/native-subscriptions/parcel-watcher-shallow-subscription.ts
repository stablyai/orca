import { statSync, watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Event as ParcelWatcherEvent } from '@parcel/watcher'
import { startShallowFileWatcher } from './parcel-watcher-shallow-file-subscription'
import { closeFileSystemWatcher } from './rebinding-file-watch'
import { watchedDirectoryDeletionCheck } from '../../../../../shared/file-watch/windows-deleted-directory-watch'
import { watcherDirectoryIdentity } from '../root-paths/watcher-directory-identity'
import { WATCHER_ROOT_DELETED } from '../parcel-watcher-process-failure'

export type ShallowWatcherSubscription = {
  unsubscribe: () => Promise<void>
}

// fs.watch can silently stay bound to a replaced inode; periodically check root and nested directory identity.
const REBIND_CHECK_INTERVAL_MS = 30_000

export function startShallowWatcher(
  rootPath: string,
  relativePaths: readonly string[],
  onEvents: (events: ParcelWatcherEvent[]) => void,
  onError: (error: Error) => void
): ShallowWatcherSubscription {
  // macOS directory watches stream recursive .git churn; watch individual metadata files instead.
  return process.platform === 'darwin'
    ? startShallowFileWatcher(rootPath, relativePaths, onEvents, onError)
    : startShallowDirectoryWatcher(rootPath, relativePaths, onEvents, onError)
}

export function startShallowDirectoryWatcher(
  rootPath: string,
  relativePaths: readonly string[],
  onEvents: (events: ParcelWatcherEvent[]) => void,
  onError: (error: Error) => void,
  platform: NodeJS.Platform = process.platform
): ShallowWatcherSubscription {
  const foldCase = platform === 'win32'
  const matchKey = (entry: string): string => (foldCase ? entry.toLowerCase() : entry)
  const pathsByDirectory = new Map<string, Set<string>>()
  const directoryByKey = new Map<string, string>()
  const fileNamesByDirectoryKey = new Map<string, Map<string, Set<string>>>()
  for (const relativePath of relativePaths) {
    const parts = relativePath.split(foldCase ? /[\\/]+/ : /\/+/).filter(Boolean)
    const fileName = parts.pop()
    if (!fileName) {
      continue
    }
    const parent = parts.join('/')
    const fileNames = pathsByDirectory.get(parent) ?? new Set<string>()
    fileNames.add(fileName)
    pathsByDirectory.set(parent, fileNames)
    if (parent !== '') {
      directoryByKey.set(matchKey(parent), parent)
    }
    let lookup = fileNamesByDirectoryKey.get(parent)
    if (!lookup) {
      lookup = new Map<string, Set<string>>()
      fileNamesByDirectoryKey.set(parent, lookup)
    }
    const key = matchKey(fileName)
    const registered = lookup.get(key) ?? new Set<string>()
    registered.add(fileName)
    lookup.set(key, registered)
  }

  const watchers = new Map<string, FSWatcher>()
  const boundIdentities = new Map<string, string>()
  let disposed = false
  let reportedError = false

  const reportError = (error: unknown): void => {
    if (disposed || reportedError) {
      return
    }
    reportedError = true
    onError(error instanceof Error ? error : new Error(String(error)))
  }

  const emitUpdates = (parent: string, fileNames: Iterable<string>): void => {
    onEvents(
      [...fileNames].map((fileName) => ({
        type: 'update' as const,
        path: join(rootPath, parent, fileName)
      }))
    )
  }

  const watchDirectory = (parent: string, fileNames: Set<string>, rebind = false): boolean => {
    const existing = watchers.get(parent)
    if (existing) {
      if (!rebind) {
        return true
      }
      watchers.delete(parent)
      boundIdentities.delete(parent)
      void closeFileSystemWatcher(existing)
    }
    const directoryPath = join(rootPath, parent)
    const isDirectoryDeleted = watchedDirectoryDeletionCheck(directoryPath, platform)
    try {
      const watcher = watch(directoryPath, { persistent: false }, (eventType, fileName) => {
        if (disposed) {
          return
        }
        if (isDirectoryDeleted(eventType, fileName)) {
          if (watchers.get(parent) === watcher) {
            watchers.delete(parent)
            boundIdentities.delete(parent)
          }
          void closeFileSystemWatcher(watcher)
          if (parent === '') {
            reportError(new Error(WATCHER_ROOT_DELETED))
          } else {
            // The rebind sweep re-attaches when Git recreates this directory.
            emitUpdates(parent, fileNames)
          }
          return
        }
        const name = fileName?.toString()
        if (!name) {
          emitUpdates(parent, fileNames)
          return
        }
        const key = matchKey(name)
        const matchedDir = parent === '' ? directoryByKey.get(key) : undefined
        if (matchedDir) {
          const nestedNames = pathsByDirectory.get(matchedDir)
          if (nestedNames) {
            // Rename may replace the directory inode; discard the old binding.
            watchDirectory(matchedDir, nestedNames, eventType === 'rename')
            emitUpdates(matchedDir, nestedNames)
          }
        }
        const matchedFiles = fileNamesByDirectoryKey.get(parent)?.get(key)
        if (matchedFiles) {
          emitUpdates(parent, matchedFiles)
        }
      })
      watcher.on('error', (error) => {
        // The runtime already closed it; unsubscribe must not wait on its 'close'.
        if (watchers.get(parent) === watcher) {
          watchers.delete(parent)
          boundIdentities.delete(parent)
        }
        reportError(error)
      })
      watchers.set(parent, watcher)
      return true
    } catch (error) {
      // Nested metadata directories may not exist until Git creates them.
      if (parent === '') {
        reportError(error)
      }
      return false
    }
  }

  const directoryIdentitySync = (parent: string): string | null => {
    try {
      const entry = statSync(join(rootPath, parent), { bigint: true })
      return watcherDirectoryIdentity(entry)
    } catch {
      return null
    }
  }

  const directoryIdentity = async (parent: string): Promise<string | null> => {
    try {
      const entry = await stat(join(rootPath, parent), { bigint: true })
      return watcherDirectoryIdentity(entry)
    } catch {
      return null
    }
  }

  const refreshBinding = async (parent: string, fileNames: Set<string>): Promise<void> => {
    const identity = await directoryIdentity(parent)
    if (disposed || identity === null) {
      return
    }
    const bound = boundIdentities.get(parent)
    if (bound === identity) {
      return
    }
    // Appeared or replaced directories need a fresh binding and resync.
    if (!watchDirectory(parent, fileNames, true)) {
      return
    }
    boundIdentities.set(parent, identity)
    emitUpdates(parent, fileNames)
  }

  const rebindTimer = setInterval(() => {
    if (disposed) {
      return
    }
    for (const [parent, fileNames] of pathsByDirectory) {
      void refreshBinding(parent, fileNames)
    }
  }, REBIND_CHECK_INTERVAL_MS)
  rebindTimer.unref?.()

  for (const [parent, fileNames] of pathsByDirectory) {
    // Read identity before binding: a racing replacement then causes a safe rebind instead of pinning a dead watch to the new inode.
    const identityBeforeBind = directoryIdentitySync(parent)
    watchDirectory(parent, fileNames)
    if (watchers.has(parent) && identityBeforeBind !== null) {
      boundIdentities.set(parent, identityBeforeBind)
    }
  }

  return {
    unsubscribe: async () => {
      disposed = true
      clearInterval(rebindTimer)
      await Promise.all([...watchers.values()].map(closeFileSystemWatcher))
    }
  }
}
