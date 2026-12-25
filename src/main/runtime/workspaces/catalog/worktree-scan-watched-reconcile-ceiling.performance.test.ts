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
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { setFullWindowLiveChecker } from '../../../host/full-window-broadcast-port'
import type { WorktreeBaseSubscription } from '../../../ipc/worktrees/creation/worktree-base-directory-poller'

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
vi.mock('./repo-worktree-resolution-scan', () => ({ scanLocalRepoWorktreesForResolution }))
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
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { setWorktreeAdminWatchEpochReader } from './worktree-scan-admin-budget'
import { RepoWorktreeScans } from './repo-worktree-scans'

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

describe('watched worktree reconcile ceiling performance contract', () => {
  beforeEach(() => {
    // Another test file in this worker may have registered one.
    setFullWindowLiveChecker(null)
    setWorktreeCatalogRouteResolver(null)
    setWorktreeAdminWatchEpochReader(null)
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
    setWorktreeAdminWatchEpochReader(null)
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
    setWorktreeAdminWatchEpochReader((repoId) =>
      repoId === watchedRepo.id && watchedLive ? 1 : undefined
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
    watchedLive = false
    vi.setSystemTime(1_000_000 + 18 * 60_000)
    await listDetectedGitWorktrees(store, watchedRepo)
    expect(watchedScans).toBe(2)
  })

  it("reuses an oversized repo's runtime rows for 5 min while the watch is quiet, and rescans once it reports a change", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const { repoDir, commonDir, worktreeDir } = makeGitRepoFixture('oversized')
    for (let i = 0; i < 513; i += 1) {
      mkdirSync(path.join(commonDir, 'worktrees', `extra-${i}`))
    }
    const [main, linked] = makeRows(repoDir, worktreeDir)
    const worktrees = [
      main,
      ...Array.from({ length: 514 }, (_, i) => ({ ...linked, path: `${linked.path}-${i}` }))
    ]
    const repo = makeRepo('oversized-quiet-watch-repo', repoDir)
    let epoch = 1
    setWorktreeAdminWatchEpochReader(() => epoch)
    scanLocalRepoWorktreesForResolution.mockReset().mockImplementation(async () => {
      // A commit landing during the first scan must not be vouched for by the epoch it moved.
      epoch = Math.max(epoch, 2)
      return { ok: true, worktrees }
    })
    const store = minimalStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a store without projects only answers the repo's local route.
    const runtimeStore = store as unknown as RuntimeStore
    const scans = new RepoWorktreeScans({
      getStore: () => runtimeStore,
      requireStore: () => runtimeStore
    })
    const scansAfterReadAt = async (seconds: number): Promise<number> => {
      vi.setSystemTime(1_000_000 + seconds * 1_000)
      await scans.list(repo)
      return scanLocalRepoWorktreesForResolution.mock.calls.length
    }

    expect(await scansAfterReadAt(0)).toBe(1)
    expect(await scansAfterReadAt(61)).toBe(2)
    expect(await scansAfterReadAt(61 + 299)).toBe(2)
    expect(await scansAfterReadAt(61 + 301)).toBe(3)
    epoch = 3
    expect(await scansAfterReadAt(61 + 301 + 61)).toBe(4)
  })
})
