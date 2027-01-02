// Perf contract: oversized 5-min reuse and the 30-min reconcile ceiling require continuous native
// git-common watch coverage across scan launch, watch disposal, shared-watch sync, narrow-watch
// generation lapses, errors, and overflows.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type { Store } from '../../../persistence/loading-store/store'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { setFullWindowLiveChecker } from '../../../host/full-window-broadcast-port'

const {
  listRepoWorktreesForDetectedScan,
  scanLocalRepoWorktreesForResolution,
  subscribeViaWatcherProcess,
  isOnNetworkVolume
} = vi.hoisted(() => ({
  listRepoWorktreesForDetectedScan: vi.fn(),
  scanLocalRepoWorktreesForResolution: vi.fn(),
  subscribeViaWatcherProcess: vi.fn(),
  isOnNetworkVolume: vi.fn()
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
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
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
let trackedWatches: ActiveWatch[] = []

function makeGitRepoFixture(name: string): {
  repoDir: string
  commonDir: string
  worktreeDir: string
} {
  const root = mkdtempSync(path.join(tmpdir(), `orca-watch-coverage-${name}-`))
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
  return { id, path: repoPath, displayName: id, badgeColor: 'blue', addedAt: 0, kind: 'git' }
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

function makeOversizedRepoFixture(name: string, prefix: string, head: string) {
  const root = mkdtempSync(path.join(tmpdir(), `orca-watch-coverage-${name}-`))
  tempDirs.push(root)
  const repoDir = path.join(root, 'repo')
  const commonDir = path.join(repoDir, '.git')
  mkdirSync(repoDir, { recursive: true })
  const repo = makeRepo(`watch-coverage-${name}`, repoDir)
  invalidateDetectedWorktreeScanCache(repo.id)
  const rows: GitWorktreeInfo[] = Array.from({ length: 600 }, (_, index) => ({
    path: index === 0 ? repoDir : path.join(root, `${prefix}-${index}`),
    head,
    branch: `refs/heads/${prefix}-${index}`,
    isBare: false,
    isMainWorktree: index === 0
  }))
  return { repoDir, commonDir, repo, rows }
}

function makeRepoWatchConfig(repoId: string) {
  return { repoId, repoName: repoId, nestWorkspaces: false }
}

function createScans(store: Store & RuntimeStore): RepoWorktreeScans {
  return new RepoWorktreeScans({ getStore: () => store, requireStore: () => store })
}

function enableLiveWatchCoverage(isWindowOpen: () => boolean = () => true): void {
  setFullWindowLiveChecker(isWindowOpen)
  setWorktreeAdminWatchCoverageTokenProvider(getLiveNativeGitCommonWatchCoverageToken)
}

function makeGitCommonWatch(
  commonDir: string,
  repoIds: readonly string[],
  subscription: ActiveWatch['subscription'] = {
    unsubscribe: async () => {},
    isNativeLive: () => true
  }
): ActiveWatch {
  const watch: ActiveWatch = {
    key: `git-common:${commonDir}`,
    kind: 'git-common',
    path: commonDir,
    repos: new Map(repoIds.map((repoId) => [repoId, makeRepoWatchConfig(repoId)])),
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
  trackedWatches.push(watch)
  return watch
}

describe('worktree scan watch coverage token lifecycle', () => {
  beforeEach(() => {
    setFullWindowLiveChecker(null)
    clearWindowlessWatchDirty()
    setWorktreeCatalogRouteResolver(null)
    setWorktreeAdminWatchCoverageTokenProvider(null)
    listRepoWorktreesForDetectedScan.mockReset()
    scanLocalRepoWorktreesForResolution.mockReset()
    subscribeViaWatcherProcess.mockReset()
    isOnNetworkVolume.mockReset()

    isOnNetworkVolume.mockResolvedValue(false)
    subscribeViaWatcherProcess.mockResolvedValue({ unsubscribe: async () => {} })
  })

  afterEach(async () => {
    vi.useRealTimers()
    for (const watch of trackedWatches) {
      clearTimeout(watch.notifyTimer ?? undefined)
      watch.watcherFailureRefresh.dispose()
      updateGitCommonWatchIndex(watch, false)
    }
    trackedWatches = []
    clearWindowlessWatchDirty()
    setFullWindowLiveChecker(null)
    setWorktreeAdminWatchCoverageTokenProvider(null)
    await disposeWorktreeBaseDirectoryWatchers().catch(() => {})
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
    tempDirs = []
  })

  it('does not promote pre-attach startup scans to 5-min oversized reuse or 30-min reconcile ceiling after watch attaches', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const startMs = 5_000_000
    vi.setSystemTime(startMs)

    const std = makeGitRepoFixture('startup-gap-std')
    const oversized = makeOversizedRepoFixture('startup-gap-oversized', 'g', 'e'.repeat(40))
    const store = minimalStore()
    const stdRepo = makeRepo('startup-gap-std-repo', std.repoDir)
    invalidateDetectedWorktreeScanCache(stdRepo.id)

    let runtimeScans = 0
    let desktopScans = 0
    scanLocalRepoWorktreesForResolution.mockImplementation(async () => {
      runtimeScans += 1
      return { ok: true, worktrees: oversized.rows }
    })
    listRepoWorktreesForDetectedScan.mockImplementation(async () => {
      desktopScans += 1
      return makeRows(std.repoDir, std.worktreeDir)
    })

    const scans = createScans(store)
    enableLiveWatchCoverage()
    const oversizedWatch = makeGitCommonWatch(oversized.commonDir, [oversized.repo.id])
    const stdWatch = makeGitCommonWatch(std.commonDir, [stdRepo.id])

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
  })

  it('rotates coverage token across backend watch disposal and re-attach so pre-close scans drop from the 30-min reconcile ceiling', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const startMs = 6_000_000
    vi.setSystemTime(startMs)

    const { repoDir, worktreeDir } = makeGitRepoFixture('backend-dispose')
    const workspaceDir = path.join(path.dirname(repoDir), 'ws')
    mkdirSync(workspaceDir, { recursive: true })
    const repo = makeRepo('backend-dispose-repo', repoDir)
    const rows = makeRows(repoDir, worktreeDir)
    invalidateDetectedWorktreeScanCache(repo.id)

    const store = minimalStore({
      settings: { workspaceDir, nestWorkspaces: false },
      repos: [repo]
    })
    let desktopScans = 0
    listRepoWorktreesForDetectedScan.mockImplementation(async () => {
      desktopScans += 1
      return rows
    })

    let windowOpen = true
    enableLiveWatchCoverage(() => windowOpen)

    try {
      scheduleWorktreeBaseDirectoryWatcherSync(store, null)
      await vi.waitFor(() => {
        expect(getLiveNativeGitCommonWatchCoverageToken(repo.id)).not.toBeNull()
      })
      const tokenBeforeClose = getLiveNativeGitCommonWatchCoverageToken(repo.id)
      await listDetectedGitWorktrees(store, repo)
      expect(desktopScans).toBe(1)

      windowOpen = false
      await disposeWorktreeBaseDirectoryWatchers()
      expect(getLiveNativeGitCommonWatchCoverageToken(repo.id)).toBeNull()

      windowOpen = true
      scheduleWorktreeBaseDirectoryWatcherSync(store, null)
      await vi.waitFor(() => {
        expect(getLiveNativeGitCommonWatchCoverageToken(repo.id)).not.toBeNull()
      })
      expect(getLiveNativeGitCommonWatchCoverageToken(repo.id)).not.toBe(tokenBeforeClose)

      vi.setSystemTime(startMs + 6 * 60_000)
      await listDetectedGitWorktrees(store, repo)
      expect(desktopScans).toBe(2)

      vi.setSystemTime(startMs + 23 * 60_000)
      await listDetectedGitWorktrees(store, repo)
      expect(desktopScans).toBe(2)
    } finally {
      await disposeWorktreeBaseDirectoryWatchers()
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

    const scans = createScans(store)
    enableLiveWatchCoverage()
    const watch = makeGitCommonWatch(repoA.commonDir, [repoA.repo.id])
    updateGitCommonWatchIndex(watch, true)

    const tokenA = getLiveNativeGitCommonWatchCoverageToken(repoA.repo.id)
    await scans.list(repoA.repo)
    await scans.list(repoB.repo)

    const nextRepos = new Map([
      [repoA.repo.id, makeRepoWatchConfig(repoA.repo.id)],
      [repoB.repo.id, makeRepoWatchConfig(repoB.repo.id)]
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

    const scans = createScans(store)
    enableLiveWatchCoverage()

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
    }
  })
})
