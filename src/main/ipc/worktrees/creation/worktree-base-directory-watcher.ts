import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { join } from 'node:path'
import { watchForPathAvailability } from '../../../filesystem/path-availability-watch'
import type { Store } from '../../../persistence/loading-store/store'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import {
  createWorktreeHeadIdentityRefreshState,
  disposeWorktreeHeadIdentityRefreshState,
  refreshWorktreeHeadIdentities
} from './worktree-head-identity-refresh'
import {
  clearPendingWorktreeBaseNotifications,
  supportsWorktreeHeadIdentityRefresh,
  updateWorktreeWatchPrimaryPath
} from './worktree-base-directory-notifications'
import type { WorktreeBaseWatchTarget } from './worktree-base-directory-event-filter'
import { EMPTY_HEAD_IDENTITY_SCOPE } from './worktree-head-identity-scope'
import {
  buildWorktreeBaseDirectoryWatchTargets,
  clearWorktreeBaseDirectoryWatchTargetWarnings
} from './worktree-base-directory-watch-targets'
import {
  type WorktreePollerWindowVisibility,
  createWorktreePollerWindowVisibility,
  startWorktreeBaseDirectoryPoller
} from './worktree-base-directory-poller'
import {
  applyActiveGitStatusRefBinding,
  clearActiveGitStatusRefBinding,
  updateActiveGitStatusRefBinding,
  type GitStatusRefBindingRequest
} from '../git/worktree-git-status-ref-watch'
import { WorktreeWatcherFailureRefreshCooldown } from './worktree-watcher-failure-refresh-cooldown'
import {
  handleLocalWatchEvents,
  handleWatchOverflow,
  isLiveNativeGitCommonWatchRepo,
  updateGitCommonWatchIndex,
  type ActiveWatch
} from './worktree-base-directory-watch-events'
import {
  notifyGitStatusChangedForRemoteClients,
  notifyWatchedWorktreeCatalogChanged
} from '../listing/watched-worktree-catalog-notification'
import {
  hasLiveFullWindowOrFallback,
  type BroadcastableWindow
} from '../../../host/full-window-broadcast-port'
import { setWorktreeAdminWatchCoveragePredicate } from '../../../runtime/workspaces/catalog/worktree-scan-admin-budget'

const activeWatches = new Map<string, ActiveWatch>()
setWorktreeAdminWatchCoveragePredicate(isLiveNativeGitCommonWatchRepo)
let syncGeneration = 0
let scheduledSync: ReturnType<typeof setTimeout> | undefined
let latestSyncContext: {
  mainWindow: BroadcastableWindow | null
  store: Store
  rewatchMountedPaths?: (paths: ReadonlySet<string>) => void
  visibility?: WorktreePollerWindowVisibility
} | null = null
export function setWorktreeGitStatusRefWatch(
  args: GitStatusRefBindingRequest,
  resolveUpstreamRef: (signal: AbortSignal) => Promise<string | undefined>
): Promise<void> {
  return updateActiveGitStatusRefBinding(args, () => activeWatches.values(), resolveUpstreamRef)
}

function createActiveWatch(
  target: WorktreeBaseWatchTarget,
  mainWindow: BroadcastableWindow | null,
  store: Store,
  subscription: ActiveWatch['subscription'],
  gitStatusRefPaths: Set<string>
): ActiveWatch {
  return {
    ...target,
    mainWindow,
    subscription,
    notifyTimer: null,
    pendingStructureRepoIds: new Set(),
    pendingGitStatusRepoIds: new Set(),
    pendingHeadIdentityRepoIds: new Set(),
    pendingHeadMoveRepoIds: new Set(),
    pendingHeadIdentityScope: EMPTY_HEAD_IDENTITY_SCOPE,
    pendingGitStatusScope: EMPTY_HEAD_IDENTITY_SCOPE,
    headIdentityRefresh: createWorktreeHeadIdentityRefreshState(),
    isRuntimeEnvironmentActive: () =>
      Boolean(store.getSettings().activeRuntimeEnvironmentId?.trim()),
    gitStatusRefPaths,
    watcherFailureRefresh: new WorktreeWatcherFailureRefreshCooldown(),
    disposed: false
  }
}

async function subscribeTarget(
  target: WorktreeBaseWatchTarget,
  mainWindow: BroadcastableWindow | null,
  store: Store
): Promise<ActiveWatch> {
  let activeWatch: ActiveWatch | null = null
  const gitStatusRefPaths = new Set<string>()
  applyActiveGitStatusRefBinding({ ...target, gitStatusRefPaths })
  // Use shallow polling/narrow streams instead of recursive workspace and Git-object FSEvents subscriptions.
  const current = () => activeWatches.get(target.key) ?? activeWatch
  const handle = (error: Error | null, events: Parameters<typeof handleLocalWatchEvents>[2]) => {
    const watch = current()
    if (watch && !watch.disposed) {
      handleLocalWatchEvents(watch, error, events, () => activeWatches.values())
    }
  }
  const subscription = await startWorktreeBaseDirectoryPoller(
    target,
    () => current()?.repos ?? target.repos,
    (events) => handle(null, events),
    {
      visibility:
        latestSyncContext?.visibility ??
        createWorktreePollerWindowVisibility(() => current()?.mainWindow ?? null),
      getGitStatusRefPaths: () => [...gitStatusRefPaths],
      onWatchError: (error) => handle(error, []),
      onOverflow: () => {
        const currentWatch = current()
        if (currentWatch) {
          handleWatchOverflow(currentWatch, () => activeWatches.values())
        }
      }
    }
  )
  activeWatch = createActiveWatch(target, mainWindow, store, subscription, gitStatusRefPaths)
  if (supportsWorktreeHeadIdentityRefresh(activeWatch)) {
    // Baseline at subscribe time so the first later head signal cannot silently skip an external commit.
    void refreshWorktreeHeadIdentities(activeWatch, activeWatch.headIdentityRefresh, false)
  }
  return activeWatch
}

async function replaceWatch(
  target: WorktreeBaseWatchTarget,
  mainWindow: BroadcastableWindow | null,
  store: Store,
  generation: number
): Promise<void> {
  const previous = activeWatches.get(target.key)
  if (previous) {
    updateGitCommonWatchIndex(previous, false)
    previous.repos = target.repos
    updateGitCommonWatchIndex(previous, true)
    previous.subscription.syncRepos?.()
    previous.mainWindow = mainWindow
    applyActiveGitStatusRefBinding(previous)
    updateWorktreeWatchPrimaryPath(previous, target.primaryWorktreePath)
    return
  }
  try {
    if (target.kind === 'git-root-recovery') {
      const ready = (): void => {
        const watch = activeWatches.get(target.key)
        if (!watch || watch.disposed) {
          return
        }
        // Remove the stopped subscription before syncing: the volume can disappear again.
        void removeWatch(target.key)
        const paths = new Set([target.path])
        for (const repoId of watch.repos.keys()) {
          for (const worktreeId of Object.keys(
            readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID, repoId)
          )) {
            const checkout = splitWorktreeId(worktreeId)
            if (checkout) {
              paths.add(checkout.worktreePath)
            }
          }
          notifyWatchedWorktreeCatalogChanged(watch.mainWindow, repoId)
          notifyGitStatusChangedForRemoteClients(repoId, null)
        }
        latestSyncContext?.rewatchMountedPaths?.(paths)
        if (hasLiveFullWindowOrFallback(watch.mainWindow)) {
          scheduleWorktreeBaseDirectoryWatcherSync(store, watch.mainWindow)
        }
      }
      const stopGitMarker = watchForPathAvailability(join(target.path, '.git'), ready)
      const stopBareHead = watchForPathAvailability(join(target.path, 'HEAD'), ready, (s) =>
        s.isFile()
      )
      const unsubscribe = async (): Promise<void> => {
        stopGitMarker()
        stopBareHead()
      }
      activeWatches.set(
        target.key,
        createActiveWatch(target, mainWindow, store, { unsubscribe }, new Set())
      )
      return
    }
    const activeWatch = await subscribeTarget(target, mainWindow, store)
    if (generation !== syncGeneration) {
      await disposeActiveWatch(activeWatch, 'stale')
      return
    }
    applyActiveGitStatusRefBinding(activeWatch)
    activeWatches.set(target.key, activeWatch)
    updateGitCommonWatchIndex(activeWatch, true)
  } catch (error) {
    console.warn(`[worktree-base-watcher] failed to watch ${target.path}:`, error)
  }
}

async function disposeActiveWatch(watch: ActiveWatch, label?: string): Promise<void> {
  watch.disposed = true
  clearTimeout(watch.notifyTimer ?? undefined)
  disposeWorktreeHeadIdentityRefreshState(watch.headIdentityRefresh)
  watch.watcherFailureRefresh.dispose()
  clearPendingWorktreeBaseNotifications(watch)
  await watch.subscription.unsubscribe().catch((error) => {
    const prefix = label ? ` ${label}` : ''
    console.warn(`[worktree-base-watcher] failed to unwatch${prefix} ${watch.path}:`, error)
  })
}

async function removeWatch(key: string): Promise<void> {
  const watch = activeWatches.get(key)
  if (!watch) {
    return
  }
  activeWatches.delete(key)
  updateGitCommonWatchIndex(watch, false)
  await disposeActiveWatch(watch)
}

const WORKTREE_BASE_WATCH_SYNC_CONCURRENCY = 8

export async function syncWorktreeBaseDirectoryWatchers(
  store: Store,
  mainWindow: BroadcastableWindow | null
): Promise<void> {
  const generation = ++syncGeneration
  const targets = await buildWorktreeBaseDirectoryWatchTargets(store)
  if (generation !== syncGeneration) {
    return
  }
  const staleKeys = [...activeWatches.keys()].filter((key) => !targets.has(key))
  await mapWithConcurrency(staleKeys, WORKTREE_BASE_WATCH_SYNC_CONCURRENCY, async (key) => {
    if (generation !== syncGeneration) {
      return
    }
    await removeWatch(key)
  })
  if (generation !== syncGeneration) {
    return
  }
  await mapWithConcurrency(
    [...targets.values()],
    WORKTREE_BASE_WATCH_SYNC_CONCURRENCY,
    async (target) => {
      if (generation !== syncGeneration) {
        return
      }
      await replaceWatch(target, mainWindow, store, generation)
    }
  )
}

export function setWorktreeBaseDirectoryWatcherSyncContext(
  store: Store,
  mainWindow: BroadcastableWindow | null,
  rewatchMountedPaths?: (paths: ReadonlySet<string>) => void,
  visibility?: WorktreePollerWindowVisibility
): void {
  latestSyncContext = { store, mainWindow, rewatchMountedPaths, visibility }
  // Real windows release retained sync context when the last full window closes (F6).
  if (mainWindow && 'once' in mainWindow && typeof mainWindow.once === 'function') {
    mainWindow.once('closed', () => {
      if (
        latestSyncContext?.mainWindow === mainWindow &&
        !hasLiveFullWindowOrFallback(mainWindow)
      ) {
        latestSyncContext = null
      }
    })
  }
}

export function scheduleWorktreeBaseDirectoryWatcherSync(
  store: Store,
  mainWindow: BroadcastableWindow | null
): void {
  clearTimeout(scheduledSync)
  scheduledSync = setTimeout(() => {
    scheduledSync = undefined
    if (!hasLiveFullWindowOrFallback(mainWindow)) {
      return
    }
    void syncWorktreeBaseDirectoryWatchers(store, mainWindow)
  }, 100)
}

export function scheduleCurrentWorktreeBaseDirectoryWatcherSync(): void {
  if (!latestSyncContext || !hasLiveFullWindowOrFallback(latestSyncContext.mainWindow)) {
    return
  }
  scheduleWorktreeBaseDirectoryWatcherSync(latestSyncContext.store, latestSyncContext.mainWindow)
}

export async function disposeWorktreeBaseDirectoryWatchers(): Promise<void> {
  syncGeneration++
  latestSyncContext = null
  clearActiveGitStatusRefBinding()
  clearTimeout(scheduledSync)
  scheduledSync = undefined
  await Promise.all([...activeWatches.keys()].map((key) => removeWatch(key)))
  clearWorktreeBaseDirectoryWatchTargetWarnings()
}
