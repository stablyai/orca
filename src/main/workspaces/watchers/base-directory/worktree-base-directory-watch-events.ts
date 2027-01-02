import {
  collectLocalWorktreeBaseChanges,
  hasCollectedWorktreeBaseChanges
} from './worktree-base-directory-change-collector'
import {
  pathRelativeToWorktreeWatchRoot,
  type WorktreeBaseWatchTarget
} from './worktree-base-directory-event-filter'
import {
  isWindowlessWatchDirtyRepo,
  recordWindowlessWatchDirty,
  scheduleWorktreeBaseNotification,
  type WorktreeBaseNotificationWatch
} from './worktree-base-directory-notifications'
import {
  invalidateActiveGitStatusRefResolution,
  invalidateGitStatusRefResolutionForPaths
} from '../git-directory/worktree-git-status-ref-watch'
import type { WorktreeBaseSubscription } from './worktree-base-directory-poller'
import type { WorktreeWatcherFailureRefreshCooldown } from './worktree-watcher-failure-refresh-cooldown'
import { invalidateSparseCheckoutCacheForRepoId } from '../../catalog/register-sparse-checkout-cache-invalidation'
import { runWorktreeChangeInvalidators } from '../../catalog/worktree-change-invalidators'
import { recheckWatchedRepoGitRemote } from '../../catalog/watched-worktree-catalog-notification'
import { hasLiveFullWindowOrFallback } from '../../../host/full-window-broadcast-port'

export type ActiveWatch = WorktreeBaseNotificationWatch & {
  subscription: WorktreeBaseSubscription
  gitStatusRefPaths: Set<string>
  watcherFailureRefresh: WorktreeWatcherFailureRefreshCooldown
}

type GitCommonWatchCoverageEntry = {
  watch: ActiveWatch
  repoAttachToken: number
  lastNativeGeneration: number | null
}

const gitCommonWatchByRepoId = new Map<string, GitCommonWatchCoverageEntry>()
let nextRepoWatchAttachToken = 0

function readNativeLiveGeneration(watch: ActiveWatch): number | null {
  if (watch.disposed) {
    return null
  }
  if (watch.subscription.nativeLiveGeneration) {
    return watch.subscription.nativeLiveGeneration()
  }
  return watch.subscription.isNativeLive?.() === true ? 0 : null
}

function attachGitCommonWatchRepo(
  repoId: string,
  watch: ActiveWatch,
  nativeGeneration: number | null
): void {
  if (gitCommonWatchByRepoId.get(repoId)?.watch === watch) {
    return
  }
  gitCommonWatchByRepoId.set(repoId, {
    watch,
    repoAttachToken: ++nextRepoWatchAttachToken,
    lastNativeGeneration: nativeGeneration
  })
}

export function updateGitCommonWatchIndex(watch: ActiveWatch, add: boolean): void {
  if (watch.kind !== 'git-common') {
    return
  }
  const nativeGeneration = add ? readNativeLiveGeneration(watch) : null
  for (const repoId of watch.repos.keys()) {
    if (add) {
      attachGitCommonWatchRepo(repoId, watch, nativeGeneration)
    } else if (gitCommonWatchByRepoId.get(repoId)?.watch === watch) {
      gitCommonWatchByRepoId.delete(repoId)
    }
  }
}

export function syncGitCommonWatchRepos(
  watch: ActiveWatch,
  nextRepos: WorktreeBaseWatchTarget['repos']
): void {
  if (watch.kind !== 'git-common') {
    return
  }
  const nativeGeneration = readNativeLiveGeneration(watch)
  for (const repoId of watch.repos.keys()) {
    if (!nextRepos.has(repoId) && gitCommonWatchByRepoId.get(repoId)?.watch === watch) {
      gitCommonWatchByRepoId.delete(repoId)
    }
  }
  for (const repoId of nextRepos.keys()) {
    attachGitCommonWatchRepo(repoId, watch, nativeGeneration)
  }
}

function rotateGitCommonWatchCoverageTokens(watch: ActiveWatch): void {
  if (watch.kind !== 'git-common') {
    return
  }
  for (const repoId of watch.repos.keys()) {
    const entry = gitCommonWatchByRepoId.get(repoId)
    if (entry?.watch === watch) {
      entry.repoAttachToken = ++nextRepoWatchAttachToken
    }
  }
}

export function getLiveNativeGitCommonWatchCoverageToken(repoId: string): number | null {
  const entry = gitCommonWatchByRepoId.get(repoId)
  if (!entry) {
    return null
  }
  const nativeGeneration = readNativeLiveGeneration(entry.watch)
  if (nativeGeneration === null) {
    entry.lastNativeGeneration = null
    return null
  }
  if (entry.lastNativeGeneration !== nativeGeneration) {
    entry.lastNativeGeneration = nativeGeneration
    entry.repoAttachToken = ++nextRepoWatchAttachToken
  }
  if (isWindowlessWatchDirtyRepo(repoId) || !hasLiveFullWindowOrFallback(entry.watch.mainWindow)) {
    return null
  }
  return entry.repoAttachToken
}

function recordWindowlessEventLoss(
  watch: ActiveWatch,
  getActiveWatches: () => Iterable<ActiveWatch>
): void {
  invalidateActiveGitStatusRefResolution(watch, getActiveWatches)
  for (const repoId of watch.repos.keys()) {
    invalidateSparseCheckoutCacheForRepoId(repoId)
  }
  recordWindowlessWatchDirty(watch.repos.keys(), true)
}

export function handleLocalWatchEvents(
  watch: ActiveWatch,
  error: Error | null,
  events: { type: 'create' | 'update' | 'delete'; path: string }[],
  getActiveWatches: () => Iterable<ActiveWatch>
): void {
  if (watch.disposed) {
    return
  }
  const hasLiveWindow = hasLiveFullWindowOrFallback(watch.mainWindow)
  if (error) {
    rotateGitCommonWatchCoverageTokens(watch)
    console.warn(`[worktree-base-watcher] watcher failed for ${watch.path}:`, error)
    if (!hasLiveWindow) {
      recordWindowlessEventLoss(watch, getActiveWatches)
      return
    }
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
  if (hasLiveWindow && hasSharedGitConfigEvent(watch, events)) {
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
  if (hasCollectedWorktreeBaseChanges(changes)) {
    scheduleWorktreeBaseNotification(watch, changes)
  }
}

// Overflow proves event loss; refresh structure, status and heads without the transient-error cooldown.
export function handleWatchOverflow(
  watch: ActiveWatch,
  getActiveWatches: () => Iterable<ActiveWatch>
): void {
  if (watch.disposed) {
    return
  }
  rotateGitCommonWatchCoverageTokens(watch)
  if (!hasLiveFullWindowOrFallback(watch.mainWindow)) {
    recordWindowlessEventLoss(watch, getActiveWatches)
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
