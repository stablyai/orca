import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'
import { watchedDirectoryDeletionCheck } from '../../../shared/file-watch/windows-deleted-directory-watch'

const DEBOUNCE_MS = 100
const RECONCILE_POLL_MS = 60_000

export type HostTerminalPolicyWatcher = {
  /** Re-attaches directly to the policy directory (e.g., after `save()` creates or recreates it). */
  ensureDirectWatch(): void
  /** Re-checks watcher health when the policy file is absent (e.g., if the directory was removed). */
  reverifyWatch(): void
  dispose(): void
}

function namesMatch(actual: string, expected: string): boolean {
  return process.platform === 'win32'
    ? actual.toLowerCase() === expected.toLowerCase()
    : actual === expected
}

/**
 * Watches the terminal policy directory for external edits without periodic idle polling.
 * Watches the nearest existing ancestor until the policy directory is created, and falls back
 * to a slow unref'd timer only if `fs.watch` is unavailable on the filesystem.
 */
export function watchHostTerminalPolicy(
  filePath: string,
  onChange: () => void
): HostTerminalPolicyWatcher {
  const targetDir = dirname(filePath)
  const targetName = basename(filePath)
  const parentDir = dirname(targetDir)
  const grandParentDir = dirname(parentDir)
  let disposed = false
  let watchedDir: string | undefined
  let watcher: FSWatcher | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined

  const closeWatcher = (): void => {
    watchedDir = undefined
    if (watcher) {
      try {
        watcher.close()
      } catch {
        // Ignore close errors on already-closed watchers.
      }
      watcher = undefined
    }
  }

  const clearTimers = (): void => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    if (fallbackTimer !== undefined) {
      clearTimeout(fallbackTimer)
      fallbackTimer = undefined
    }
  }

  const scheduleRefresh = (): void => {
    if (disposed || debounceTimer !== undefined) {
      return
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      if (disposed) {
        return
      }
      if (watchedDir !== targetDir) {
        attach(false)
      }
      onChange()
    }, DEBOUNCE_MS)
    debounceTimer.unref?.()
  }

  const scheduleReconcilePoll = (): void => {
    if (disposed || fallbackTimer !== undefined) {
      return
    }
    fallbackTimer = setTimeout(() => {
      fallbackTimer = undefined
      if (disposed) {
        return
      }
      attach(false)
      onChange()
      scheduleReconcilePoll()
    }, RECONCILE_POLL_MS)
    fallbackTimer.unref?.()
  }

  const openWatcher = (dir: string): FSWatcher | undefined => {
    const isDirect = dir === targetDir
    const expectedChild = isDirect
      ? targetName
      : dir === parentDir
        ? basename(targetDir)
        : basename(parentDir)
    const isDirDeleted = watchedDirectoryDeletionCheck(dir)
    try {
      const next = watch(dir, { persistent: false }, (eventType, filename) => {
        if (disposed) {
          return
        }
        if (isDirDeleted(eventType, filename)) {
          // Closing ends libuv's re-arm loop; the refresh re-attaches to a surviving ancestor.
          closeWatcher()
          scheduleRefresh()
          return
        }
        if (filename && !namesMatch(filename, expectedChild)) {
          return
        }
        if (!isDirect) {
          attach(false)
        }
        scheduleRefresh()
      })
      next.on('error', () => {
        if (watcher === next) {
          closeWatcher()
          scheduleReconcilePoll()
        }
      })
      return next
    } catch {
      return undefined
    }
  }

  const attach = (forceReopenDirect: boolean): void => {
    if (disposed) {
      return
    }
    if (!forceReopenDirect && watchedDir === targetDir && watcher) {
      return
    }
    const candidates = [targetDir]
    if (parentDir !== targetDir) {
      candidates.push(parentDir)
    }
    if (grandParentDir !== parentDir) {
      candidates.push(grandParentDir)
    }
    for (const dir of candidates) {
      if (!forceReopenDirect && watchedDir === dir && watcher) {
        return
      }
      const next = openWatcher(dir)
      if (next) {
        closeWatcher()
        watcher = next
        watchedDir = dir
        return
      }
    }
    closeWatcher()
  }

  attach(false)
  scheduleReconcilePoll()

  return {
    ensureDirectWatch(): void {
      if (!disposed) {
        attach(true)
      }
    },
    reverifyWatch(): void {
      if (!disposed && watchedDir === targetDir) {
        attach(true)
      }
    },
    dispose(): void {
      disposed = true
      closeWatcher()
      clearTimers()
    }
  }
}
