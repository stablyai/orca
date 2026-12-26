import {
  collectLocalWorktreeBaseChanges,
  hasCollectedWorktreeBaseChanges
} from './worktree-base-directory-change-collector'
import { pathRelativeToWorktreeWatchRoot } from './worktree-base-directory-event-filter'
import {
  scheduleWorktreeBaseNotification,
  type WorktreeBaseNotificationWatch
} from './worktree-base-directory-notifications'
import {
  invalidateActiveGitStatusRefResolution,
  invalidateGitStatusRefResolutionForPaths
} from '../git/worktree-git-status-ref-watch'
import type { WorktreeBaseSubscription } from './worktree-base-directory-poller'
import type { WorktreeWatcherFailureRefreshCooldown } from './worktree-watcher-failure-refresh-cooldown'
import { invalidateSparseCheckoutCacheForRepoId } from '../listing/register-sparse-checkout-cache-invalidation'
import { runWorktreeChangeInvalidators } from '../../../workspaces/catalog/worktree-change-invalidators'
import { recheckWatchedRepoGitRemote } from '../listing/watched-worktree-catalog-notification'
import { hasLiveFullWindowOrFallback } from '../../../host/full-window-broadcast-port'
import { isSharedWatcherDeliveryStalled } from '../../filesystem/watcher-process/parcel-watcher-process'

export type ActiveWatch = WorktreeBaseNotificationWatch & {
  subscription: WorktreeBaseSubscription
  gitStatusRefPaths: Set<string>
  watcherFailureRefresh: WorktreeWatcherFailureRefreshCooldown
  /** Moves on every listing or head change and on event loss; process-unique so a replaced watch never repeats one. */
  epoch: number
}

let lastWatchEpoch = 0

export function nextWatchEpoch(): number {
  lastWatchEpoch += 1
  return lastWatchEpoch
}

const gitCommonWatchByRepoId = new Map<string, ActiveWatch>()

export function updateGitCommonWatchIndex(watch: ActiveWatch, add: boolean): void {
  if (watch.kind !== 'git-common') {
    return
  }
  for (const repoId of watch.repos.keys()) {
    if (add) {
      gitCommonWatchByRepoId.set(repoId, watch)
    } else if (gitCommonWatchByRepoId.get(repoId) === watch) {
      gitCommonWatchByRepoId.delete(repoId)
    }
  }
}

/** Undefined unless a live native watch covers the repo. */
export function readLiveGitCommonWatchEpoch(repoId: string): number | undefined {
  const watch = gitCommonWatchByRepoId.get(repoId)
  if (
    !watch ||
    watch.disposed ||
    watch.subscription.isNativeLive?.() !== true ||
    !hasLiveFullWindowOrFallback(watch.mainWindow)
  ) {
    return undefined
  }
  // A stalled watch is silent, not quiet: a one-off epoch keeps it live but vouches for no rows.
  return isSharedWatcherDeliveryStalled() ? nextWatchEpoch() : watch.epoch
}

export function handleLocalWatchEvents(
  watch: ActiveWatch,
  error: Error | null,
  events: { type: 'create' | 'update' | 'delete'; path: string }[],
  getActiveWatches: () => Iterable<ActiveWatch>
): void {
  const windowLive = hasLiveFullWindowOrFallback(watch.mainWindow)
  if (error || !windowLive) {
    watch.epoch = nextWatchEpoch()
  }
  if (watch.disposed || !windowLive) {
    return
  }
  if (error) {
    console.warn(`[worktree-base-watcher] watcher failed for ${watch.path}:`, error)
    invalidateActiveGitStatusRefResolution(watch, getActiveWatches)
    // Events were lost: no reader may reuse rows observed before the gap, even while notification is paced.
    for (const repoId of watch.repos.keys()) {
      invalidateSparseCheckoutCacheForRepoId(repoId)
      runWorktreeChangeInvalidators(repoId)
      recheckWatchedRepoGitRemote(repoId)
    }
    const refresh = (): void => {
      if (!watch.disposed && hasLiveFullWindowOrFallback(watch.mainWindow)) {
        scheduleWorktreeBaseNotification(watch, { structureRepoIds: [...watch.repos.keys()] })
      }
    }
    if (watch.watcherFailureRefresh.consume()) {
      refresh()
    } else {
      watch.watcherFailureRefresh.defer(refresh)
    }
    return
  }
  if (hasGitCommonSparseConfigEvent(watch, events)) {
    for (const repoId of watch.repos.keys()) {
      invalidateSparseCheckoutCacheForRepoId(repoId)
    }
  }
  if (hasSharedGitConfigEvent(watch, events)) {
    for (const repoId of watch.repos.keys()) {
      recheckWatchedRepoGitRemote(repoId)
    }
  }
  invalidateGitStatusRefResolutionForPaths(
    watch,
    events.map((event) => event.path),
    getActiveWatches
  )
  const changes = collectLocalWorktreeBaseChanges(watch, events)
  if (changes.structureRepoIds.length > 0 || changes.headIdentityRepoIds.length > 0) {
    watch.epoch = nextWatchEpoch()
  }
  if (hasCollectedWorktreeBaseChanges(changes)) {
    scheduleWorktreeBaseNotification(watch, changes)
  }
}

// Overflow proves event loss; refresh structure, status and heads without the transient-error cooldown.
export function handleWatchOverflow(
  watch: ActiveWatch,
  getActiveWatches: () => Iterable<ActiveWatch>
): void {
  watch.epoch = nextWatchEpoch()
  if (watch.disposed || !hasLiveFullWindowOrFallback(watch.mainWindow)) {
    return
  }
  invalidateActiveGitStatusRefResolution(watch, getActiveWatches)
  for (const repoId of watch.repos.keys()) {
    invalidateSparseCheckoutCacheForRepoId(repoId)
    runWorktreeChangeInvalidators(repoId)
    recheckWatchedRepoGitRemote(repoId)
  }
  scheduleWorktreeBaseNotification(watch, { structureRepoIds: [...watch.repos.keys()] })
}

function hasSharedGitConfigEvent(
  watch: Pick<ActiveWatch, 'kind' | 'path'>,
  events: readonly { path: string }[]
): boolean {
  return (
    watch.kind === 'git-common' &&
    events.some(({ path }) => {
      const parts = pathRelativeToWorktreeWatchRoot(watch.path, path)
      return parts?.length === 1 && parts[0] === 'config'
    })
  )
}

/**
 * True when a git-common event batch can change sparse-checkout configuration or replace a
 * previously cached worktree path. Suppresses deletion echoes of `config.worktree` and
 * `info/sparse-checkout` only when the same batch confirms `<name>`'s admin directory is being
 * removed, keeping unrelated sibling cache entries warm across single-worktree deletions.
 */
function hasGitCommonSparseConfigEvent(
  watch: Pick<ActiveWatch, 'kind' | 'path'>,
  events: readonly { type: 'create' | 'update' | 'delete'; path: string }[]
): boolean {
  if (watch.kind !== 'git-common') {
    return false
  }
  const deletedWorktreeAdminNames = new Set<string>()
  const parsedEvents: {
    event: { type: 'create' | 'update' | 'delete'; path: string }
    parts: string[]
  }[] = []
  for (const event of events) {
    const parts = pathRelativeToWorktreeWatchRoot(watch.path, event.path)
    if (!parts) {
      continue
    }
    parsedEvents.push({ event, parts })
    if (
      event.type === 'delete' &&
      parts[0] === 'worktrees' &&
      (parts.length === 2 || (parts.length === 3 && (parts[2] === 'gitdir' || parts[2] === 'HEAD')))
    ) {
      deletedWorktreeAdminNames.add(parts[1])
    }
  }
  return parsedEvents.some(({ event, parts }) => {
    if (parts.length === 1) {
      return (
        parts[0] === 'config.worktree' ||
        parts[0] === 'config' ||
        (parts[0] === 'worktrees' && event.type !== 'update')
      )
    }
    if (parts.length === 2) {
      return (
        (parts[0] === 'info' && parts[1] === 'sparse-checkout') ||
        (parts[0] === 'worktrees' && event.type === 'create')
      )
    }
    if (parts[0] !== 'worktrees') {
      return false
    }
    if (parts.length === 3) {
      if (parts[2] === 'config.worktree') {
        return event.type !== 'delete' || !deletedWorktreeAdminNames.has(parts[1])
      }
      return (
        (parts[2] === 'gitdir' && event.type !== 'delete') ||
        (parts[2] === 'HEAD' && event.type === 'create')
      )
    }
    return (
      parts.length === 4 &&
      parts[2] === 'info' &&
      parts[3] === 'sparse-checkout' &&
      (event.type !== 'delete' || !deletedWorktreeAdminNames.has(parts[1]))
    )
  })
}
