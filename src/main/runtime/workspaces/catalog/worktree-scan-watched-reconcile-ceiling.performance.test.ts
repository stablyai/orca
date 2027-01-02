// Perf contract (#63763): while a repo's native git-common watch is live, steady-state catalog reads
// relax the forced-rescan ceiling from 5 min to 30 min; dropping coverage (fallback, error, dispose,
// network volume, reftable) immediately restores the 5-min ceiling.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type { Store } from '../../../persistence/loading-store/store'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  notifyFullWindowOpened,
  setFullWindowLiveChecker
} from '../../../host/full-window-broadcast-port'
import type { WorktreeBaseSubscription } from '../../../workspaces/watchers/base-directory/worktree-base-directory-poller'

type WatcherCallback = (
  error: Error | null,
  events: { type: 'create' | 'update' | 'delete'; path: string }[]
) => void

const {
  listRepoWorktreesForDetectedScan,
  scanLocalRepoWorktreesForResolution,
  subscribeViaWatcherProcess,
  isOnNetworkVolume,
  watcherCallbacks
} = vi.hoisted(() => ({
  listRepoWorktreesForDetectedScan: vi.fn(),
  scanLocalRepoWorktreesForResolution: vi.fn(),
  subscribeViaWatcherProcess: vi.fn(),
  isOnNetworkVolume: vi.fn(),
  watcherCallbacks: new Map<string, WatcherCallback>()
}))

vi.mock('../../../workspaces/catalog/repo-worktrees', () => ({
  listRepoWorktreesForDetectedScan
}))
vi.mock('./repo-worktree-resolution-scan', () => ({
  scanLocalRepoWorktreesForResolution
}))
vi.mock('../../../filesystem/watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess
}))
vi.mock('../../../workspaces/watchers/git-directory/worktree-git-common-network-volume', () => ({
  isOnNetworkVolume
}))

import {
  invalidateDetectedWorktreeScanCache,
  listDetectedGitWorktrees
} from '../../../workspaces/catalog/detected-worktree-scan-cache'
import {
  isLocalWorktreeMetadataPruneDue,
  requireLocalWorktreeMetadataPrune
} from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { getLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { onWorktreeCatalogHeadsPatched } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { registerWorktreeChangeInvalidator } from '../../../workspaces/catalog/worktree-change-invalidators'
import { clearWindowlessWatchDirty } from '../../../workspaces/watchers/base-directory/worktree-base-directory-notifications'
import {
  getLiveNativeGitCommonWatchCoverageToken,
  handleLocalWatchEvents,
  handleWatchOverflow,
  syncGitCommonWatchRepos,
  updateGitCommonWatchIndex,
  type ActiveWatch
} from '../../../workspaces/watchers/base-directory/worktree-base-directory-watch-events'
import {
  disposeWorktreeBaseDirectoryWatchers,
  scheduleWorktreeBaseDirectoryWatcherSync
} from '../../../workspaces/watchers/base-directory/worktree-base-directory-watcher'
import { WorktreeWatcherFailureRefreshCooldown } from '../../../workspaces/watchers/base-directory/worktree-watcher-failure-refresh-cooldown'
import { createWorktreeHeadIdentityRefreshState } from '../../../workspaces/watchers/head-identity/worktree-head-identity-refresh'
import { EMPTY_HEAD_IDENTITY_SCOPE } from '../../../workspaces/watchers/head-identity/worktree-head-identity-scope'
import { RepoWorktreeScans } from './repo-worktree-scans'
import { setWorktreeAdminWatchCoverageTokenProvider } from './worktree-scan-admin-budget'

let tempDirs: string[] = []
let activeSubs: WorktreeBaseSubscription[] = []

function makeGitRepoFixture(
  name: string,
  options?: { reftable?: boolean }
): {
  repoDir: string
  commonDir: string
  worktreeDir: string
} {
  const root = mkdtempSync(path.join(tmpdir(), `orca-watch-ceiling-${name}-`))
  tempDirs.push(root)
  const repoDir = path.join(root, 'repo')
  const commonDir = path.join(repoDir, '.git')
  const worktreeDir = path.join(root, 'wt-1')
  const linkedAdminDir = path.join(commonDir, 'worktrees', 'wt-1')
  mkdirSync(path.join(commonDir, 'refs', 'heads'), { recursive: true })
  mkdirSync(linkedAdminDir, { recursive: true })
  mkdirSync(worktreeDir, { recursive: true })
  writeFileSync(path.join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(path.join(commonDir, 'refs', 'heads', 'main'), `${'a'.repeat(40)}\n`)
  writeFileSync(path.join(linkedAdminDir, 'gitdir'), `${path.join(worktreeDir, '.git')}\n`)
  writeFileSync(path.join(linkedAdminDir, 'HEAD'), 'ref: refs/heads/main\n')
  if (options?.reftable) {
    mkdirSync(path.join(commonDir, 'reftable'), { recursive: true })
  }
  return { repoDir, commonDir, worktreeDir }
}

function minimalStore(overrides?: {
  settings?: Record<string, unknown>
  repos?: Repo[]
}): Store & RuntimeStore {
  const store = {
    getSettings: () => overrides?.settings ?? {},
    getRepos: () => overrides?.repos ?? [],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: catalog readers only read settings/repos/worktree meta via optional store methods.
  return store as unknown as Store & RuntimeStore
}

function makeRepo(id: string, repoPath: string): Repo {
  return {
    id,
    path: repoPath,
    displayName: id,
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
}

function makeRows(repoDir: string, worktreeDir: string): GitWorktreeInfo[] {
  return [
    {
      path: repoDir,
      head: 'a'.repeat(40),
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: true
    },
    {
      path: worktreeDir,
      head: 'a'.repeat(40),
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: false
    }
  ]
}

function makeOversizedRows(
  repoDir: string,
  root: string,
  prefix: string,
  head: string,
  prunableIndex?: number
): GitWorktreeInfo[] {
  return Array.from({ length: 600 }, (_, index) => ({
    path: index === 0 ? repoDir : path.join(root, `${prefix}-${index}`),
    head,
    branch: `refs/heads/${prefix}-${index}`,
    isBare: false,
    isMainWorktree: index === 0,
    ...(index === prunableIndex ? { prunable: true } : {})
  }))
}

function makeOversizedRepoFixture(name: string, prefix: string, head: string) {
  const root = mkdtempSync(path.join(tmpdir(), `orca-watch-${name}-`))
  tempDirs.push(root)
  const repoDir = path.join(root, 'repo')
  const commonDir = path.join(repoDir, '.git')
  mkdirSync(repoDir, { recursive: true })
  const repo = makeRepo(`watch-${name}-repo`, repoDir)
  invalidateDetectedWorktreeScanCache(repo.id)
  return { root, repoDir, commonDir, repo, rows: makeOversizedRows(repoDir, root, prefix, head) }
}

function makeGitCommonWatch(
  commonDir: string,
  repoIds: readonly string[],
  subscription: ActiveWatch['subscription'] = {
    unsubscribe: async () => {},
    isNativeLive: () => true
  }
): ActiveWatch {
  return {
    key: `git-common:${commonDir}`,
    kind: 'git-common',
    path: commonDir,
    repos: new Map(
      repoIds.map((repoId) => [repoId, { repoId, repoName: repoId, nestWorkspaces: false }])
    ),
    mainWindow: null,
    subscription,
    notifyTimer: null,
    pendingStructureRepoIds: new Set(),
    pendingGitStatusRepoIds: new Set(),
    pendingHeadIdentityRepoIds: new Set(),
    pendingHeadMoveRepoIds: new Set(),
    pendingHeadIdentityScope: EMPTY_HEAD_IDENTITY_SCOPE,
    pendingGitStatusScope: EMPTY_HEAD_IDENTITY_SCOPE,
    headIdentityRefresh: createWorktreeHeadIdentityRefreshState(),
    isRuntimeEnvironmentActive: () => false,
    gitStatusRefPaths: new Set(),
    watcherFailureRefresh: new WorktreeWatcherFailureRefreshCooldown(),
    disposed: false
  }
}

describe('watched worktree reconcile ceiling performance contract', () => {
  beforeEach(() => {
    // Another test file in this worker may have registered one.
    setFullWindowLiveChecker(null)
    clearWindowlessWatchDirty()
    setWorktreeCatalogRouteResolver(null)
    setWorktreeAdminWatchCoverageTokenProvider(null)
    listRepoWorktreesForDetectedScan.mockReset()
    scanLocalRepoWorktreesForResolution.mockReset()
    subscribeViaWatcherProcess.mockReset()
    isOnNetworkVolume.mockReset()
    watcherCallbacks.clear()

    isOnNetworkVolume.mockResolvedValue(false)
    subscribeViaWatcherProcess.mockImplementation(
      async (watchPath: string, cb: WatcherCallback) => {
        watcherCallbacks.set(watchPath, cb)
        return { unsubscribe: async () => {} }
      }
    )
  })

  afterEach(async () => {
    vi.useRealTimers()
    clearWindowlessWatchDirty()
    setWorktreeAdminWatchCoverageTokenProvider(null)
    await disposeWorktreeBaseDirectoryWatchers().catch(() => {})
    await Promise.all(activeSubs.map((sub) => sub.unsubscribe().catch(() => {})))
    activeSubs = []
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
    tempDirs = []
  })

  it('skips 5-min forced rescans over 17 min when watch is live and restores 5-min ceiling when coverage drops', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)

    const { repoDir, worktreeDir } = makeGitRepoFixture('steady')
    const store = minimalStore()
    const rows = makeRows(repoDir, worktreeDir)
    const unwatchedRepo = makeRepo('unwatched-ceiling-repo', repoDir)
    const watchedRepo = makeRepo('watched-ceiling-repo', repoDir)
    invalidateDetectedWorktreeScanCache(unwatchedRepo.id)
    invalidateDetectedWorktreeScanCache(watchedRepo.id)

    let unwatchedScans = 0
    let watchedScans = 0
    listRepoWorktreesForDetectedScan.mockImplementation(async (repo: Repo) => {
      if (repo.id === unwatchedRepo.id) {
        unwatchedScans += 1
      } else {
        watchedScans += 1
      }
      return rows
    })

    let watchedToken: number | null = 1
    setWorktreeAdminWatchCoverageTokenProvider((repoId) =>
      repoId === watchedRepo.id ? watchedToken : null
    )

    // Initial startup scan for both repos.
    await listDetectedGitWorktrees(store, unwatchedRepo)
    await listDetectedGitWorktrees(store, watchedRepo)
    expect(unwatchedScans).toBe(1)
    expect(watchedScans).toBe(1)

    // Poll every 60 s for 17 minutes with unchanged admin state.
    for (let minute = 1; minute <= 17; minute += 1) {
      vi.setSystemTime(1_000_000 + minute * 60_000)
      await listDetectedGitWorktrees(store, unwatchedRepo)
      await listDetectedGitWorktrees(store, watchedRepo)
    }

    // Without watch coverage, the 3.75-5 min ceiling forces >= 3 rescans in 17 min.
    expect(unwatchedScans).toBeGreaterThanOrEqual(4)
    // With live watch coverage, the 22.5-30 min ceiling runs 0 forced rescans in 17 min.
    expect(watchedScans).toBe(1)

    // Dropping watch coverage mid-run immediately restores the 5-min ceiling on the next read.
    watchedToken = null
    vi.setSystemTime(1_000_000 + 18 * 60_000)
    await listDetectedGitWorktrees(store, watchedRepo)
    expect(watchedScans).toBe(2)
  })

  it('reuses watched oversized (>512) observations for 5 min on runtime while keeping desktop at 12-60 s adaptive TTL for off-root prunable updates', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const startMs = 1_000_000
    vi.setSystemTime(startMs)

    const root = mkdtempSync(path.join(tmpdir(), 'orca-watch-oversized-'))
    tempDirs.push(root)
    const repoDir = path.join(root, 'oversized-repo')
    mkdirSync(repoDir, { recursive: true })

    const store = minimalStore()
    const repo = makeRepo('watched-oversized-repo', repoDir)
    const rows = makeOversizedRows(repoDir, root, 'wt', 'a'.repeat(40))
    const prunableRows = makeOversizedRows(repoDir, root, 'wt', 'a'.repeat(40), 1)
    let desktopRows = rows
    invalidateDetectedWorktreeScanCache(repo.id)

    let desktopScans = 0
    let runtimeScans = 0
    listRepoWorktreesForDetectedScan.mockImplementation(async () => {
      desktopScans += 1
      return desktopRows
    })
    scanLocalRepoWorktreesForResolution.mockImplementation(async () => {
      runtimeScans += 1
      return { ok: true, worktrees: rows }
    })

    const scans = new RepoWorktreeScans({
      getStore: () => store,
      requireStore: () => store
    })

    let watchedToken: number | null = 1
    setWorktreeAdminWatchCoverageTokenProvider((repoId) =>
      repoId === repo.id ? watchedToken : null
    )

    // Runtime reuses its continuously watched oversized observation through 4 minutes without desktop rescans.
    await scans.list(repo)
    expect(runtimeScans).toBe(1)
    expect(desktopScans).toBe(0)

    for (const offsetSeconds of [60, 120, 180, 240]) {
      vi.setSystemTime(startMs + offsetSeconds * 1_000)
      await scans.list(repo)
    }
    expect(runtimeScans).toBe(1)
    expect(scans.cachedSuccess(repo, 'notification')?.ok).toBe(true)

    // Past the 5-minute reconcile interval, one fresh runtime scan refreshes the shared observation.
    const reconcileMs = startMs + 305_000
    vi.setSystemTime(reconcileMs)
    await scans.list(repo)
    expect(runtimeScans).toBe(2)

    // Desktop keeps its 12-60 s adaptive TTL (12 s at 600 rows) so an off-root raw delete clears on refresh.
    desktopRows = prunableRows
    vi.setSystemTime(reconcileMs + 5_000)
    const cachedDesktop = await listDetectedGitWorktrees(store, repo)
    expect(desktopScans).toBe(0)
    expect(cachedDesktop.gitWorktrees[1]?.prunable).toBeUndefined()

    const desktopRefreshMs = reconcileMs + 15_000
    vi.setSystemTime(desktopRefreshMs)
    const refreshedDesktop = await listDetectedGitWorktrees(store, repo)
    expect(desktopScans).toBe(1)
    expect(refreshedDesktop.gitWorktrees[1]?.prunable).toBe(true)

    // Runtime still reuses that continuously watched desktop observation for 5 minutes.
    vi.setSystemTime(desktopRefreshMs + 120_000)
    await scans.list(repo)
    expect(runtimeScans).toBe(2)

    // Arming destructive metadata pruning forces a fresh desktop scan even inside the 12 s window.
    const hygieneMs = desktopRefreshMs + 125_000
    vi.setSystemTime(hygieneMs)
    await listDetectedGitWorktrees(store, repo)
    expect(desktopScans).toBe(2)
    requireLocalWorktreeMetadataPrune(repo.id)
    vi.setSystemTime(hygieneMs + 5_000)
    await listDetectedGitWorktrees(store, repo)
    expect(desktopScans).toBe(3)

    // Dropping native watch coverage immediately restores the shorter unwatched runtime TTL.
    watchedToken = null
    const unwatchedRuntimeMs = hygieneMs + 70_000
    vi.setSystemTime(unwatchedRuntimeMs)
    expect(scans.cachedSuccess(repo, 'notification')).toBeUndefined()
    await scans.list(repo)
    expect(runtimeScans).toBe(3)

    // Explicit invalidation always forces an immediate rescan even when watch coverage is live.
    watchedToken = 2
    vi.setSystemTime(unwatchedRuntimeMs + 10_000)
    invalidateDetectedWorktreeScanCache(repo.id)
    await scans.list(repo)
    expect(runtimeScans).toBe(4)
  })

  it('invalidates oversized watched catalogs on windowless structural events, overflow, error, or close-race flush while ignoring index-only churn', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const startMs = 2_000_000
    vi.setSystemTime(startMs)

    const root = mkdtempSync(path.join(tmpdir(), 'orca-watch-windowless-'))
    tempDirs.push(root)
    const repoDir = path.join(root, 'oversized-windowless-repo')
    const commonDir = path.join(repoDir, '.git')
    mkdirSync(repoDir, { recursive: true })

    const store = minimalStore()
    const repo = makeRepo('watched-oversized-windowless-repo', repoDir)
    const rows = makeOversizedRows(repoDir, root, 'w', 'b'.repeat(40))
    invalidateDetectedWorktreeScanCache(repo.id)

    let desktopScans = 0
    let runtimeScans = 0
    listRepoWorktreesForDetectedScan.mockImplementation(async () => {
      desktopScans += 1
      return rows
    })
    scanLocalRepoWorktreesForResolution.mockImplementation(async () => {
      runtimeScans += 1
      return { ok: true, worktrees: rows }
    })

    const scans = new RepoWorktreeScans({
      getStore: () => store,
      requireStore: () => store
    })
    let windowOpen = true
    setFullWindowLiveChecker(() => windowOpen)
    setWorktreeAdminWatchCoverageTokenProvider(getLiveNativeGitCommonWatchCoverageToken)
    const unregisterInvalidator = registerWorktreeChangeInvalidator(
      invalidateDetectedWorktreeScanCache
    )
    const watch = makeGitCommonWatch(commonDir, [repo.id])
    updateGitCommonWatchIndex(watch, true)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      await scans.list(repo)
      expect(runtimeScans).toBe(1)

      // Status-only index writes while windowless must not invalidate the 5-min watched catalog.
      windowOpen = false
      handleLocalWatchEvents(
        watch,
        null,
        [{ type: 'update', path: path.join(commonDir, 'index') }],
        () => [watch]
      )
      windowOpen = true
      notifyFullWindowOpened()
      vi.setSystemTime(startMs + 120_000)
      await scans.list(repo)
      expect(runtimeScans).toBe(1)

      // External git worktree add while windowless invalidates when the window reopens.
      windowOpen = false
      handleLocalWatchEvents(
        watch,
        null,
        [{ type: 'create', path: path.join(commonDir, 'worktrees', 'wt-new') }],
        () => [watch]
      )
      windowOpen = true
      notifyFullWindowOpened()
      const afterAddMs = startMs + 180_000
      vi.setSystemTime(afterAddMs)
      await scans.list(repo)
      expect(runtimeScans).toBe(2)

      // External logs/HEAD-only commits classify as headIdentityRepoIds and flush on reopen.
      windowOpen = false
      handleLocalWatchEvents(
        watch,
        null,
        [{ type: 'update', path: path.join(commonDir, 'worktrees', 'wt-1', 'logs', 'HEAD') }],
        () => [watch]
      )
      windowOpen = true
      notifyFullWindowOpened()
      const afterCommitMs = afterAddMs + 60_000
      vi.setSystemTime(afterCommitMs)
      await scans.list(repo)
      expect(runtimeScans).toBe(3)

      // Watcher overflow while windowless invalidates on reopen instead of reusing rows for 5 min.
      windowOpen = false
      handleWatchOverflow(watch, () => [watch])
      windowOpen = true
      notifyFullWindowOpened()
      const afterOverflowMs = afterCommitMs + 60_000
      vi.setSystemTime(afterOverflowMs)
      await scans.list(repo)
      expect(runtimeScans).toBe(4)

      // Watcher error while windowless also flushes invalidation on reopen.
      windowOpen = false
      handleLocalWatchEvents(watch, new Error('fsevents interrupted'), [], () => [watch])
      windowOpen = true
      notifyFullWindowOpened()
      const afterErrorMs = afterOverflowMs + 60_000
      vi.setSystemTime(afterErrorMs)
      await scans.list(repo)
      expect(runtimeScans).toBe(5)

      // A structural event buffered right before closing flushes once the window reopens.
      handleLocalWatchEvents(
        watch,
        null,
        [{ type: 'delete', path: path.join(commonDir, 'worktrees', 'wt-1') }],
        () => [watch]
      )
      windowOpen = false
      vi.advanceTimersByTime(300)
      windowOpen = true
      notifyFullWindowOpened()
      const afterCloseFlushMs = afterErrorMs + 60_000
      vi.setSystemTime(afterCloseFlushMs)
      await scans.list(repo)
      expect(runtimeScans).toBe(6)

      // A logs/HEAD commit buffered right before closing also flushes on reopen, invalidating desktop inside < 12 s.
      handleLocalWatchEvents(
        watch,
        null,
        [{ type: 'update', path: path.join(commonDir, 'logs', 'HEAD') }],
        () => [watch]
      )
      windowOpen = false
      vi.advanceTimersByTime(300)
      windowOpen = true
      notifyFullWindowOpened()
      vi.setSystemTime(afterCloseFlushMs + 5_000)
      await listDetectedGitWorktrees(store, repo)
      expect(desktopScans).toBe(1)
    } finally {
      warnSpy.mockRestore()
      clearTimeout(watch.notifyTimer ?? undefined)
      watch.watcherFailureRefresh.dispose()
      updateGitCommonWatchIndex(watch, false)
      clearWindowlessWatchDirty()
      unregisterInvalidator()
      setFullWindowLiveChecker(null)
    }
  })

  it('preserves runtime adaptive TTL, scan generation, and prune gate across repeated windowless commits and flushes once on reopen', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const startMs = 3_000_000
    vi.setSystemTime(startMs)

    const root = mkdtempSync(path.join(tmpdir(), 'orca-watch-commit-burst-'))
    tempDirs.push(root)
    const repoDir = path.join(root, 'commit-burst-repo')
    const commonDir = path.join(repoDir, '.git')
    mkdirSync(repoDir, { recursive: true })

    const store = minimalStore()
    const repo = makeRepo('windowless-commit-burst-repo', repoDir)
    const rows = makeOversizedRows(repoDir, root, 'c', 'c'.repeat(40))
    invalidateDetectedWorktreeScanCache(repo.id)

    let desktopScans = 0
    let runtimeScans = 0
    listRepoWorktreesForDetectedScan.mockImplementation(async () => {
      desktopScans += 1
      return rows
    })
    scanLocalRepoWorktreesForResolution.mockImplementation(async () => {
      runtimeScans += 1
      return { ok: true, worktrees: rows }
    })

    const scans = new RepoWorktreeScans({
      getStore: () => store,
      requireStore: () => store
    })
    let windowOpen = true
    setFullWindowLiveChecker(() => windowOpen)
    setWorktreeAdminWatchCoverageTokenProvider(getLiveNativeGitCommonWatchCoverageToken)
    const unregisterInvalidator = registerWorktreeChangeInvalidator(
      invalidateDetectedWorktreeScanCache
    )
    const patchedRepoIds: string[] = []
    const unsubscribePatched = onWorktreeCatalogHeadsPatched((repoId) => {
      patchedRepoIds.push(repoId)
    })
    const watch = makeGitCommonWatch(commonDir, [repo.id])
    updateGitCommonWatchIndex(watch, true)

    try {
      await listDetectedGitWorktrees(store, repo)
      expect(desktopScans).toBe(1)
      expect(runtimeScans).toBe(0)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(false)
      const generationBefore = getLocalWorktreeScanGeneration(repo.id)

      // Repeated windowless commits must not trigger runtime rescans, generation bumps, or pruning.
      windowOpen = false
      for (let i = 1; i <= 5; i += 1) {
        vi.setSystemTime(startMs + i * 4_000)
        handleLocalWatchEvents(
          watch,
          null,
          [
            { type: 'update', path: path.join(commonDir, 'logs', 'HEAD') },
            { type: 'update', path: path.join(commonDir, 'worktrees', 'wt-1', 'logs', 'HEAD') },
            { type: 'update', path: path.join(commonDir, 'worktrees', 'wt-1', 'HEAD') },
            { type: 'update', path: path.join(commonDir, 'packed-refs') }
          ],
          () => [watch]
        )
        await scans.list(repo)
      }
      expect(runtimeScans).toBe(0)
      expect(desktopScans).toBe(1)
      expect(getLocalWorktreeScanGeneration(repo.id)).toBe(generationBefore)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(false)
      expect(patchedRepoIds).toEqual([])

      // Reopening flushes head-only repos once without bumping scan generation or arming pruning.
      windowOpen = true
      notifyFullWindowOpened()
      notifyFullWindowOpened()
      expect(patchedRepoIds).toEqual([repo.id])
      expect(getLocalWorktreeScanGeneration(repo.id)).toBe(generationBefore)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(false)

      vi.setSystemTime(startMs + 60_000)
      await scans.list(repo)
      expect(runtimeScans).toBe(1)

      // Structural changes while windowless stay deferred until reopen, then run full invalidators.
      windowOpen = false
      handleLocalWatchEvents(
        watch,
        null,
        [{ type: 'create', path: path.join(commonDir, 'worktrees', 'wt-added') }],
        () => [watch]
      )
      expect(getLocalWorktreeScanGeneration(repo.id)).toBe(generationBefore)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(false)

      windowOpen = true
      notifyFullWindowOpened()
      expect(getLocalWorktreeScanGeneration(repo.id)).toBeGreaterThan(generationBefore)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(true)

      vi.setSystemTime(startMs + 65_000)
      await listDetectedGitWorktrees(store, repo)
      expect(desktopScans).toBe(2)
    } finally {
      clearTimeout(watch.notifyTimer ?? undefined)
      watch.watcherFailureRefresh.dispose()
      updateGitCommonWatchIndex(watch, false)
      clearWindowlessWatchDirty()
      unsubscribePatched()
      unregisterInvalidator()
      setFullWindowLiveChecker(null)
    }
  })

  it('clears runtime failure backoff when a deferred head-only flush invalidates the failed revision', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const startMs = 4_000_000
    vi.setSystemTime(startMs)

    const root = mkdtempSync(path.join(tmpdir(), 'orca-watch-backoff-recovery-'))
    tempDirs.push(root)
    const repoDir = path.join(root, 'backoff-recovery-repo')
    const commonDir = path.join(repoDir, '.git')
    mkdirSync(repoDir, { recursive: true })

    const store = minimalStore()
    const repo = makeRepo('windowless-backoff-recovery-repo', repoDir)
    const rows = (head: string): GitWorktreeInfo[] => makeOversizedRows(repoDir, root, 'r', head)
    invalidateDetectedWorktreeScanCache(repo.id)

    listRepoWorktreesForDetectedScan.mockResolvedValue(rows('c'.repeat(40)))
    let runtimeScans = 0
    let failRuntime = true
    scanLocalRepoWorktreesForResolution.mockImplementation(async () => {
      runtimeScans += 1
      return failRuntime
        ? { ok: false, worktrees: [], error: new Error('transient git timeout') }
        : { ok: true, worktrees: rows('d'.repeat(40)) }
    })

    const scans = new RepoWorktreeScans({
      getStore: () => store,
      requireStore: () => store
    })
    let windowOpen = true
    setFullWindowLiveChecker(() => windowOpen)
    setWorktreeAdminWatchCoverageTokenProvider(getLiveNativeGitCommonWatchCoverageToken)
    const watch = makeGitCommonWatch(commonDir, [repo.id])
    updateGitCommonWatchIndex(watch, true)

    try {
      await listDetectedGitWorktrees(store, repo)
      const generationBefore = getLocalWorktreeScanGeneration(repo.id)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(false)

      // Runtime scan fails while windowless, recording backoff while keeping last-good rows.
      windowOpen = false
      vi.setSystemTime(startMs + 35_000)
      const failed = await scans.list(repo)
      expect(runtimeScans).toBe(1)
      expect(failed.ok).toBe(false)
      expect('storedRows' in failed).toBe(false)
      expect(failed.worktrees).toHaveLength(600)

      // Without invalidation, backoff still holds and keeps last-good rows.
      failRuntime = false
      vi.setSystemTime(startMs + 40_000)
      const backedOff = await scans.list(repo)
      expect(runtimeScans).toBe(1)
      expect('storedRows' in backedOff).toBe(false)
      expect(backedOff.worktrees).toHaveLength(600)

      // A deferred head-only flush invalidates the failed revision and allows recovery.
      handleLocalWatchEvents(
        watch,
        null,
        [{ type: 'update', path: path.join(commonDir, 'logs', 'HEAD') }],
        () => [watch]
      )
      windowOpen = true
      notifyFullWindowOpened()
      vi.setSystemTime(startMs + 45_000)
      const recovered = await scans.list(repo)
      expect(runtimeScans).toBe(2)
      expect(recovered.ok).toBe(true)
      expect('storedRows' in recovered).toBe(false)
      expect(recovered.worktrees).toHaveLength(600)
      expect(recovered.worktrees[0]?.head).toBe('d'.repeat(40))
      expect(getLocalWorktreeScanGeneration(repo.id)).toBe(generationBefore)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(false)
    } finally {
      clearTimeout(watch.notifyTimer ?? undefined)
      watch.watcherFailureRefresh.dispose()
      updateGitCommonWatchIndex(watch, false)
      clearWindowlessWatchDirty()
      setFullWindowLiveChecker(null)
    }
  })

  it('does not promote pre-attach startup scans to 5-min oversized reuse or 30-min reconcile ceiling after watch attaches', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const startMs = 5_000_000
    vi.setSystemTime(startMs)

    const { repoDir: stdDir, commonDir: stdCommonDir, worktreeDir } =
      makeGitRepoFixture('startup-gap-std')
    const oversized = makeOversizedRepoFixture('startup-gap-oversized', 'g', 'e'.repeat(40))
    const store = minimalStore()
    const stdRepo = makeRepo('startup-gap-std-repo', stdDir)
    invalidateDetectedWorktreeScanCache(stdRepo.id)

    let runtimeScans = 0
    let desktopScans = 0
    scanLocalRepoWorktreesForResolution.mockImplementation(async () => {
      runtimeScans += 1
      return { ok: true, worktrees: oversized.rows }
    })
    listRepoWorktreesForDetectedScan.mockImplementation(async () => {
      desktopScans += 1
      return makeRows(stdDir, worktreeDir)
    })

    const scans = new RepoWorktreeScans({ getStore: () => store, requireStore: () => store })
    setFullWindowLiveChecker(() => true)
    setWorktreeAdminWatchCoverageTokenProvider(getLiveNativeGitCommonWatchCoverageToken)
    const oversizedWatch = makeGitCommonWatch(oversized.commonDir, [oversized.repo.id])
    const stdWatch = makeGitCommonWatch(stdCommonDir, [stdRepo.id])

    try {
      await scans.list(oversized.repo)
      await listDetectedGitWorktrees(store, stdRepo)
      updateGitCommonWatchIndex(oversizedWatch, true)
      updateGitCommonWatchIndex(stdWatch, true)

      vi.setSystemTime(startMs + 35_000)
      expect(scans.cachedSuccess(oversized.repo, 'notification')).toBeUndefined()
      await scans.list(oversized.repo)
      expect(runtimeScans).toBe(2)

      vi.setSystemTime(startMs + 275_000)
      await scans.list(oversized.repo)
      expect(runtimeScans).toBe(2)

      vi.setSystemTime(startMs + 6 * 60_000)
      await listDetectedGitWorktrees(store, stdRepo)
      expect(desktopScans).toBe(2)

      vi.setSystemTime(startMs + 23 * 60_000)
      await listDetectedGitWorktrees(store, stdRepo)
      expect(desktopScans).toBe(2)
    } finally {
      oversizedWatch.watcherFailureRefresh.dispose()
      stdWatch.watcherFailureRefresh.dispose()
      updateGitCommonWatchIndex(oversizedWatch, false)
      updateGitCommonWatchIndex(stdWatch, false)
      setFullWindowLiveChecker(null)
    }
  })

  it('rotates coverage token across backend watch disposal and re-attach so pre-close scans cannot reuse 5-min TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const startMs = 6_000_000
    vi.setSystemTime(startMs)

    const { repoDir } = makeGitRepoFixture('backend-dispose')
    const root = path.dirname(repoDir)
    const workspaceDir = path.join(root, 'ws')
    mkdirSync(workspaceDir, { recursive: true })
    const repo = makeRepo('backend-dispose-repo', repoDir)
    const rows = makeOversizedRows(repoDir, root, 'b', 'f'.repeat(40))
    invalidateDetectedWorktreeScanCache(repo.id)

    const store = minimalStore({
      settings: { workspaceDir, nestWorkspaces: false },
      repos: [repo]
    })
    let runtimeScans = 0
    scanLocalRepoWorktreesForResolution.mockImplementation(async () => {
      runtimeScans += 1
      return { ok: true, worktrees: rows }
    })

    const scans = new RepoWorktreeScans({ getStore: () => store, requireStore: () => store })
    let windowOpen = true
    setFullWindowLiveChecker(() => windowOpen)
    setWorktreeAdminWatchCoverageTokenProvider(getLiveNativeGitCommonWatchCoverageToken)

    try {
      scheduleWorktreeBaseDirectoryWatcherSync(store, null)
      await vi.waitFor(() =>
        expect(getLiveNativeGitCommonWatchCoverageToken(repo.id)).not.toBeNull()
      )
      const tokenBeforeClose = getLiveNativeGitCommonWatchCoverageToken(repo.id)
      await scans.list(repo)
      expect(runtimeScans).toBe(1)

      windowOpen = false
      await disposeWorktreeBaseDirectoryWatchers()
      expect(getLiveNativeGitCommonWatchCoverageToken(repo.id)).toBeNull()

      windowOpen = true
      scheduleWorktreeBaseDirectoryWatcherSync(store, null)
      await vi.waitFor(() =>
        expect(getLiveNativeGitCommonWatchCoverageToken(repo.id)).not.toBeNull()
      )
      expect(getLiveNativeGitCommonWatchCoverageToken(repo.id)).not.toBe(tokenBeforeClose)

      vi.setSystemTime(startMs + 35_000)
      await scans.list(repo)
      expect(runtimeScans).toBe(2)
    } finally {
      await disposeWorktreeBaseDirectoryWatchers()
      setFullWindowLiveChecker(null)
    }
  })

  it('preserves existing repo coverage while isolating newly joined repos during shared-watch syncGitCommonWatchRepos', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const startMs = 7_000_000
    vi.setSystemTime(startMs)

    const repoA = makeOversizedRepoFixture('shared-sync-a', 'a', '1'.repeat(40))
    const repoB = makeOversizedRepoFixture('shared-sync-b', 'b', '2'.repeat(40))
    const store = minimalStore()

    let scansA = 0
    let scansB = 0
    scanLocalRepoWorktreesForResolution.mockImplementation(async (repoPath: string) => {
      if (repoPath === repoA.repoDir) {
        scansA += 1
        return { ok: true, worktrees: repoA.rows }
      }
      scansB += 1
      return { ok: true, worktrees: repoB.rows }
    })

    const scans = new RepoWorktreeScans({ getStore: () => store, requireStore: () => store })
    setFullWindowLiveChecker(() => true)
    setWorktreeAdminWatchCoverageTokenProvider(getLiveNativeGitCommonWatchCoverageToken)
    const watch = makeGitCommonWatch(repoA.commonDir, [repoA.repo.id])
    updateGitCommonWatchIndex(watch, true)

    try {
      const tokenA = getLiveNativeGitCommonWatchCoverageToken(repoA.repo.id)
      await scans.list(repoA.repo)
      await scans.list(repoB.repo)

      const nextRepos = new Map([
        [repoA.repo.id, { repoId: repoA.repo.id, repoName: repoA.repo.id, nestWorkspaces: false }],
        [repoB.repo.id, { repoId: repoB.repo.id, repoName: repoB.repo.id, nestWorkspaces: false }]
      ])
      syncGitCommonWatchRepos(watch, nextRepos)
      watch.repos = nextRepos

      expect(getLiveNativeGitCommonWatchCoverageToken(repoA.repo.id)).toBe(tokenA)
      expect(getLiveNativeGitCommonWatchCoverageToken(repoB.repo.id)).not.toBeNull()

      vi.setSystemTime(startMs + 120_000)
      await scans.list(repoA.repo)
      await scans.list(repoB.repo)
      expect(scansA).toBe(1)
      expect(scansB).toBe(2)
    } finally {
      watch.watcherFailureRefresh.dispose()
      updateGitCommonWatchIndex(watch, false)
      setFullWindowLiveChecker(null)
    }
  })

  it('rotates coverage token on narrow-watch nativeLiveGeneration lapse, interruption error, and overflow', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const startMs = 8_000_000
    vi.setSystemTime(startMs)

    const fixture = makeOversizedRepoFixture('gen-rotate', 'g', '3'.repeat(40))
    const store = minimalStore()
    let runtimeScans = 0
    scanLocalRepoWorktreesForResolution.mockImplementation(async () => {
      runtimeScans += 1
      return { ok: true, worktrees: fixture.rows }
    })

    const scans = new RepoWorktreeScans({ getStore: () => store, requireStore: () => store })
    setFullWindowLiveChecker(() => true)
    setWorktreeAdminWatchCoverageTokenProvider(getLiveNativeGitCommonWatchCoverageToken)

    let nativeGen: number | null = 1
    const watch = makeGitCommonWatch(fixture.commonDir, [fixture.repo.id], {
      unsubscribe: async () => {},
      isNativeLive: () => nativeGen !== null,
      nativeLiveGeneration: () => nativeGen
    })
    updateGitCommonWatchIndex(watch, true)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const token1 = getLiveNativeGitCommonWatchCoverageToken(fixture.repo.id)
      await scans.list(fixture.repo)
      expect(runtimeScans).toBe(1)

      nativeGen = null
      nativeGen = 2
      const token2 = getLiveNativeGitCommonWatchCoverageToken(fixture.repo.id)
      expect(token2).not.toBeNull()
      expect(token2).not.toBe(token1)

      vi.setSystemTime(startMs + 35_000)
      await scans.list(fixture.repo)
      expect(runtimeScans).toBe(2)

      handleLocalWatchEvents(watch, new Error('Git common watcher interrupted'), [], () => [watch])
      const token3 = getLiveNativeGitCommonWatchCoverageToken(fixture.repo.id)
      expect(token3).not.toBe(token2)

      vi.setSystemTime(startMs + 70_000)
      await scans.list(fixture.repo)
      expect(runtimeScans).toBe(3)

      handleWatchOverflow(watch, () => [watch])
      const token4 = getLiveNativeGitCommonWatchCoverageToken(fixture.repo.id)
      expect(token4).not.toBe(token3)

      vi.setSystemTime(startMs + 105_000)
      await scans.list(fixture.repo)
      expect(runtimeScans).toBe(4)
    } finally {
      warnSpy.mockRestore()
      clearTimeout(watch.notifyTimer ?? undefined)
      watch.watcherFailureRefresh.dispose()
      updateGitCommonWatchIndex(watch, false)
      setFullWindowLiveChecker(null)
    }
  })
})
