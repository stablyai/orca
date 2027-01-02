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
import { setFullWindowLiveChecker } from '../../../host/full-window-broadcast-port'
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
import { requireLocalWorktreeMetadataPrune } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { RepoWorktreeScans } from './repo-worktree-scans'
import { setWorktreeAdminWatchCoveragePredicate } from './worktree-scan-admin-budget'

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

function minimalStore(): Store & RuntimeStore {
  const store = {
    getSettings: () => ({}),
    getRepos: () => [],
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

describe('watched worktree reconcile ceiling performance contract', () => {
  beforeEach(() => {
    // Another test file in this worker may have registered one.
    setFullWindowLiveChecker(null)
    setWorktreeCatalogRouteResolver(null)
    setWorktreeAdminWatchCoveragePredicate(null)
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
    setWorktreeAdminWatchCoveragePredicate(null)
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

    let watchedLive = true
    setWorktreeAdminWatchCoveragePredicate((repoId) => repoId === watchedRepo.id && watchedLive)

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
    watchedLive = false
    vi.setSystemTime(1_000_000 + 18 * 60_000)
    await listDetectedGitWorktrees(store, watchedRepo)
    expect(watchedScans).toBe(2)
  })

  it('reuses watched oversized (>512) observations for 5 min across desktop and runtime, and rescans immediately on hygiene, watch drop, or invalidation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const startMs = 1_000_000
    vi.setSystemTime(startMs)

    const root = mkdtempSync(path.join(tmpdir(), 'orca-watch-oversized-'))
    tempDirs.push(root)
    const repoDir = path.join(root, 'oversized-repo')
    mkdirSync(repoDir, { recursive: true })

    const store = minimalStore()
    const repo = makeRepo('watched-oversized-repo', repoDir)
    const rows: GitWorktreeInfo[] = Array.from({ length: 600 }, (_, index) => ({
      path: index === 0 ? repoDir : path.join(root, `wt-${index}`),
      head: 'a'.repeat(40),
      branch: `refs/heads/b-${index}`,
      isBare: false,
      isMainWorktree: index === 0
    }))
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

    let watchedLive = true
    setWorktreeAdminWatchCoveragePredicate((repoId) => repoId === repo.id && watchedLive)

    await listDetectedGitWorktrees(store, repo)
    expect(desktopScans).toBe(1)
    expect(runtimeScans).toBe(0)

    // Both desktop and runtime reuse the watched oversized observation through 4 minutes.
    for (const offsetSeconds of [60, 120, 180, 240]) {
      vi.setSystemTime(startMs + offsetSeconds * 1_000)
      await listDetectedGitWorktrees(store, repo)
      await scans.list(repo)
    }
    expect(desktopScans).toBe(1)
    expect(runtimeScans).toBe(0)
    expect(scans.cachedSuccess(repo, 'notification')?.ok).toBe(true)

    // Past the 5-minute reconcile interval, one fresh scan refreshes the shared observation.
    const reconcileMs = startMs + 305_000
    vi.setSystemTime(reconcileMs)
    await scans.list(repo)
    expect(runtimeScans).toBe(1)
    expect(desktopScans).toBe(1)

    vi.setSystemTime(reconcileMs + 90_000)
    await listDetectedGitWorktrees(store, repo)
    expect(desktopScans).toBe(1)

    // Arming destructive metadata pruning forces a fresh desktop scan even inside the 5-min window.
    const hygieneMs = reconcileMs + 120_000
    vi.setSystemTime(hygieneMs)
    requireLocalWorktreeMetadataPrune(repo.id)
    await listDetectedGitWorktrees(store, repo)
    expect(desktopScans).toBe(2)

    // Dropping native watch coverage immediately restores the shorter unwatched TTL.
    watchedLive = false
    const unwatchedRuntimeMs = hygieneMs + 65_000
    vi.setSystemTime(unwatchedRuntimeMs)
    expect(scans.cachedSuccess(repo, 'notification')).toBeUndefined()
    await scans.list(repo)
    expect(runtimeScans).toBe(2)

    vi.setSystemTime(unwatchedRuntimeMs + 15_000)
    await listDetectedGitWorktrees(store, repo)
    expect(desktopScans).toBe(3)

    // Explicit invalidation always forces an immediate rescan even when watch coverage is live.
    watchedLive = true
    vi.setSystemTime(unwatchedRuntimeMs + 20_000)
    invalidateDetectedWorktreeScanCache(repo.id)
    await scans.list(repo)
    expect(runtimeScans).toBe(3)
  })
})
