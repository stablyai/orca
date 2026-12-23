// Perf contract (#63763): while a repo's native git-common watch is live, steady-state catalog reads
// relax the forced-rescan ceiling from 5 min to 30 min; dropping coverage (fallback, error, dispose,
// network volume, reftable) immediately restores the 5-min ceiling.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Store } from '../../../persistence/loading-store/store'
import { setFullWindowLiveChecker } from '../../../host/full-window-broadcast-port'
import { watcherHostFailure } from '../../../ipc/filesystem/watcher-process/parcel-watcher-process-failure'
import type { WorktreeBaseWatchTarget } from '../../../ipc/worktrees/creation/worktree-base-directory-event-filter'
import type { WorktreeBaseSubscription } from '../../../ipc/worktrees/creation/worktree-base-directory-poller'

type WatcherCallback = (
  error: Error | null,
  events: { type: 'create' | 'update' | 'delete'; path: string }[]
) => void

const {
  listRepoWorktreesForDetectedScan,
  subscribeViaWatcherProcess,
  isOnNetworkVolume,
  watcherCallbacks
} = vi.hoisted(() => ({
  listRepoWorktreesForDetectedScan: vi.fn(),
  subscribeViaWatcherProcess: vi.fn(),
  isOnNetworkVolume: vi.fn(),
  watcherCallbacks: new Map<string, WatcherCallback>()
}))

vi.mock('../../../workspaces/catalog/repo-worktrees', () => ({
  listRepoWorktreesForDetectedScan
}))
vi.mock('../../../ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess
}))
vi.mock('../../../ipc/worktrees/git/worktree-git-common-network-volume', () => ({
  isOnNetworkVolume
}))

import {
  invalidateDetectedWorktreeScanCache,
  listDetectedGitWorktrees
} from '../../../ipc/worktrees/listing/detected-worktree-scan-cache'
import {
  isLiveNativeGitCommonWatchRepo,
  updateGitCommonWatchIndex,
  type ActiveWatch
} from '../../../ipc/worktrees/creation/worktree-base-directory-watch-events'
import { startGitCommonWatch } from '../../../ipc/worktrees/git/worktree-git-common-watch'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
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

function minimalStore(): Store {
  const store = {
    getSettings: () => ({}),
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listDetectedGitWorktrees only reads settings/worktree meta via optional store methods.
  return store as unknown as Store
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

function makeWatchTarget(commonDir: string, repoId: string): WorktreeBaseWatchTarget {
  return {
    key: `git-common:${commonDir}`,
    kind: 'git-common',
    path: commonDir,
    repos: new Map([[repoId, { repoId, repoName: repoId, nestWorkspaces: false }]])
  }
}

const alwaysVisible = {
  isWindowVisible: () => true,
  onWindowBecameVisible: () => () => {}
}

describe('watched worktree reconcile ceiling performance contract', () => {
  beforeEach(() => {
    // Another test file in this worker may have registered one.
    setFullWindowLiveChecker(null)
    setWorktreeCatalogRouteResolver(null)
    setWorktreeAdminWatchCoveragePredicate(null)
    listRepoWorktreesForDetectedScan.mockReset()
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

  it('drops isNativeLive when git-common watch enters polling fallback, errors, disposes, or runs on network/reftable repos', async () => {
    // 1. Narrow watch enters polling fallback via crash fuse.
    const { commonDir: commonA } = makeGitRepoFixture('fallback')
    const subA = await startGitCommonWatch(
      makeWatchTarget(commonA, 'repo-a'),
      () => {},
      60_000,
      'linux',
      alwaysVisible
    )
    activeSubs.push(subA)
    expect(subA.isNativeLive?.()).toBe(true)

    watcherCallbacks.get(path.join(commonA, 'worktrees'))?.(
      watcherHostFailure('crash fuse', 'supervisor_crash_fuse'),
      []
    )
    expect(subA.isNativeLive?.()).toBe(false)

    // 2. Primary watch errors mid-run.
    const { commonDir: commonB } = makeGitRepoFixture('primary-err')
    const subB = await startGitCommonWatch(
      makeWatchTarget(commonB, 'repo-b'),
      () => {},
      60_000,
      'linux',
      alwaysVisible
    )
    activeSubs.push(subB)
    expect(subB.isNativeLive?.()).toBe(true)

    watcherCallbacks.get(commonB)?.(new Error('primary watch failed'), [])
    expect(subB.isNativeLive?.()).toBe(false)

    // 3. Watch disposed mid-run.
    const { commonDir: commonC } = makeGitRepoFixture('dispose')
    const subC = await startGitCommonWatch(
      makeWatchTarget(commonC, 'repo-c'),
      () => {},
      60_000,
      'linux',
      alwaysVisible
    )
    activeSubs.push(subC)
    expect(subC.isNativeLive?.()).toBe(true)
    await subC.unsubscribe()
    expect(subC.isNativeLive?.()).toBe(false)

    // 4. Network volume repo never reports live native coverage.
    const { commonDir: commonD } = makeGitRepoFixture('network')
    isOnNetworkVolume.mockResolvedValueOnce(true)
    const subD = await startGitCommonWatch(
      makeWatchTarget(commonD, 'repo-d'),
      () => {},
      60_000,
      'linux',
      alwaysVisible
    )
    activeSubs.push(subD)
    expect(subD.isNativeLive?.()).toBe(false)

    // 5. Reftable repo never reports live native coverage.
    const { commonDir: commonE } = makeGitRepoFixture('reftable', { reftable: true })
    const subE = await startGitCommonWatch(
      makeWatchTarget(commonE, 'repo-e'),
      () => {},
      60_000,
      'linux',
      alwaysVisible
    )
    activeSubs.push(subE)
    expect(subE.isNativeLive?.()).toBe(false)
  })

  it('keeps watch-coverage lookup O(1) across N=10 and N=100 repos and cleans up on unindex', () => {
    for (const count of [10, 100]) {
      let isNativeLiveCalls = 0
      let isDestroyedCalls = 0
      let reposHasCalls = 0
      const watches: ActiveWatch[] = []
      for (let i = 0; i < count; i += 1) {
        const repoId = `scale-repo-${count}-${i}`
        const repos = new Map([[repoId, { repoId, repoName: repoId, nestWorkspaces: false }]])
        const originalHas = repos.has.bind(repos)
        repos.has = (key: string): boolean => {
          reposHasCalls += 1
          return originalHas(key)
        }
        const watch = {
          key: `git-common:/repos/${repoId}/.git`,
          kind: 'git-common',
          path: `/repos/${repoId}/.git`,
          repos,
          disposed: false,
          mainWindow: {
            isDestroyed: () => {
              isDestroyedCalls += 1
              return false
            }
          },
          subscription: {
            unsubscribe: async () => {},
            isNativeLive: () => {
              isNativeLiveCalls += 1
              return true
            }
          }
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: index and predicate only read kind, repos, disposed, subscription.isNativeLive, and mainWindow.isDestroyed.
        const activeWatch = watch as unknown as ActiveWatch
        watches.push(activeWatch)
        updateGitCommonWatchIndex(activeWatch, true)
      }

      try {
        for (let i = 0; i < count; i += 1) {
          expect(isLiveNativeGitCommonWatchRepo(`scale-repo-${count}-${i}`)).toBe(true)
        }
        // O(1) indexed lookup: 0 candidate map scans and exactly 1 isNativeLive + 1 isDestroyed call per repo.
        expect(reposHasCalls).toBe(0)
        expect(isNativeLiveCalls).toBe(count)
        expect(isDestroyedCalls).toBe(count)
      } finally {
        for (const watch of watches) {
          updateGitCommonWatchIndex(watch, false)
        }
      }

      isNativeLiveCalls = 0
      isDestroyedCalls = 0
      reposHasCalls = 0
      expect(isLiveNativeGitCommonWatchRepo(`scale-repo-${count}-0`)).toBe(false)
      expect(reposHasCalls).toBe(0)
      expect(isNativeLiveCalls).toBe(0)
      expect(isDestroyedCalls).toBe(0)
    }
  })
})
