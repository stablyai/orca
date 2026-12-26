import { join } from 'node:path'
import type {
  WorktreeBasePollEvent,
  WorktreeBaseSubscription,
  WorktreePollerWindowVisibility
} from '../base-directory/worktree-base-directory-poller'
import { PRIMARY_CHECKOUT_METADATA_FILES } from './worktree-git-common-metadata-files'
import {
  createWorktreeStatOwner,
  readWorktreeStats,
  WORKTREE_STAT_RETRY_MS
} from '../stat-worker/worktree-stat-client'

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
  let revision: number | undefined
  const stop = new AbortController()
  const { owner, forget } = createWorktreeStatOwner()
  const read = async (bootstrap = false) => {
    const result = await readWorktreeStats(
      {
        type: 'git-primary',
        owner,
        commonDirPath,
        previous: revision,
        statusRefPaths: getStatusRefPaths(),
        includePrimary
      },
      stop.signal,
      bootstrap
    )
    if (result.type !== 'git-primary') {
      throw new Error('Unexpected Git primary stat reply')
    }
    return result
  }
  revision = (await read(true).catch(() => undefined))?.revision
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
      const events =
        revision !== undefined && !next.reset
          ? next.events
          : [
              ...(includePrimary
                ? PRIMARY_CHECKOUT_METADATA_FILES.map((name) => join(commonDirPath, name))
                : []),
              ...getStatusRefPaths()
            ].map((path) => ({ type: 'update' as const, path }))
      revision = next.revision
      if (events.length > 0) {
        onEvents(events)
      }
    } catch {
      failed = true
    } finally {
      ticking = false
    }
    if (!disposed) {
      const nextDelay = failed
        ? Math.min(pollIntervalMs, WORKTREE_STAT_RETRY_MS)
        : Math.max(0, Math.min(pollIntervalMs, pollIntervalMs - (Date.now() - startedAt)))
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
    revision ? pollIntervalMs : Math.min(pollIntervalMs, WORKTREE_STAT_RETRY_MS)
  )
  timer.unref?.()

  return {
    unsubscribe: async () => {
      disposed = true
      stop.abort()
      forget()
      if (timer) {
        clearTimeout(timer)
      }
      unsubscribeVisibility()
    }
  }
}
