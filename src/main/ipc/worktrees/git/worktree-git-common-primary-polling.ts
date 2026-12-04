import { join } from 'node:path'
import type {
  WorktreeBasePollEvent,
  WorktreeBaseSubscription,
  WorktreePollerWindowVisibility
} from '../creation/worktree-base-directory-poller'
import { PRIMARY_CHECKOUT_METADATA_FILES } from './worktree-git-common-metadata-files'
import { readWorktreeStats, WORKTREE_STAT_RETRY_MS } from '../stat-worker/worktree-stat-client'

export async function startGitCommonPrimaryPolling(
  commonDirPath: string,
  getStatusRefPaths: () => readonly string[],
  onEvents: (events: WorktreeBasePollEvent[]) => void,
  pollIntervalMs: number,
  visibility: WorktreePollerWindowVisibility,
  onFullScan?: () => void,
  /** false: the shallow watcher covers the primary files; poll only status refs. */
  includePrimary = true
): Promise<WorktreeBaseSubscription> {
  let disposed = false
  let ticking = false
  let snapshot: Uint8Array | undefined
  const stop = new AbortController()
  const read = async () => {
    const result = await readWorktreeStats(
      {
        type: 'git-primary',
        commonDirPath,
        previous: snapshot,
        statusRefPaths: getStatusRefPaths(),
        includePrimary
      },
      stop.signal
    )
    if (result.type !== 'git-primary') {
      throw new Error('Unexpected Git primary stat reply')
    }
    return result
  }
  snapshot = (await read().catch(() => undefined))?.snapshot
  let timer: ReturnType<typeof setTimeout> | null = null
  let parkedWhileHidden = false

  const tick = async (): Promise<void> => {
    timer = null
    if (disposed) {
      return
    }
    if (!visibility.isWindowVisible()) {
      parkedWhileHidden = true
      return
    }
    if (ticking) {
      return
    }
    ticking = true
    const startedAt = Date.now()
    if (includePrimary) {
      onFullScan?.()
    }
    let failed = false
    try {
      const next = await read()
      if (disposed) {
        return
      }
      const events = snapshot
        ? next.events
        : [
            ...(includePrimary
              ? PRIMARY_CHECKOUT_METADATA_FILES.map((name) => join(commonDirPath, name))
              : []),
            ...getStatusRefPaths()
          ].map((path) => ({ type: 'update' as const, path }))
      snapshot = next.snapshot
      if (events.length > 0) {
        onEvents(events)
      }
    } catch {
      failed = true
    } finally {
      ticking = false
    }
    if (!disposed) {
      const interval = failed ? Math.min(pollIntervalMs, WORKTREE_STAT_RETRY_MS) : pollIntervalMs
      const nextDelay = Math.max(0, Math.min(interval, interval - (Date.now() - startedAt)))
      timer = setTimeout(() => void tick(), nextDelay)
      timer.unref?.()
    }
  }

  const unsubscribeVisibility = visibility.onWindowBecameVisible(() => {
    if (disposed || !parkedWhileHidden) {
      return
    }
    parkedWhileHidden = false
    void tick()
  })
  timer = setTimeout(
    () => void tick(),
    snapshot ? pollIntervalMs : Math.min(pollIntervalMs, WORKTREE_STAT_RETRY_MS)
  )
  timer.unref?.()

  return {
    unsubscribe: async () => {
      disposed = true
      stop.abort()
      if (timer) {
        clearTimeout(timer)
      }
      unsubscribeVisibility()
    }
  }
}
