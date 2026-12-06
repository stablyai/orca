// Fleet-scale stall fix (#51984): giant repos (thousands of worktrees) previously re-probed and re-ran full
// `git worktree list` every 5s whenever any single worktree moved a ref. Guards duty-cycle-bounded
// adaptive TTL through the real listDetectedGitWorktrees entry point while keeping small repos at 5s
// and explicit invalidations immediate.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Store } from '../../../persistence/loading-store/store'

const { listRepoWorktreesForDetectedScan, createLocalAdminFingerprintVerifier } = vi.hoisted(
  () => ({
    listRepoWorktreesForDetectedScan: vi.fn(),
    createLocalAdminFingerprintVerifier: vi.fn()
  })
)

vi.mock('../../../workspaces/catalog/repo-worktrees', () => ({
  listRepoWorktreesForDetectedScan
}))
vi.mock('./repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier
}))

import {
  invalidateDetectedWorktreeScanCache,
  listDetectedGitWorktrees
} from '../../../ipc/worktrees/listing/detected-worktree-scan-cache'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import {
  adaptiveWorktreeScanTtlMs,
  MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS
} from './runtime-worktree-scan-cache'
import { WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS } from './worktree-scan-admin-budget'

function makeWorktrees(count: number, repoTag: string, commitSeq: number): GitWorktreeInfo[] {
  const head = String(commitSeq).padStart(40, '0')
  return Array.from({ length: count }, (_, i) => ({
    path: `/repos/${repoTag}/wt-${i}`,
    head,
    branch: `refs/heads/b-${i}`,
    isBare: false,
    isMainWorktree: i === 0
  }))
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

describe('adaptive worktree scan TTL performance contract', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    // An earlier OrcaRuntime in this worker may leave its route resolver installed, which skips the scans.
    setWorktreeCatalogRouteResolver(null)
    listRepoWorktreesForDetectedScan.mockReset()
    createLocalAdminFingerprintVerifier.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('bounds rescans on a 2,900-worktree repo with noisy refs while keeping small repos at 5s and invalidation immediate', async () => {
    const store = minimalStore()
    const giantRepo: Repo = {
      id: 'giant-adaptive-ttl-repo',
      path: '/repos/giant-adaptive',
      displayName: 'giant',
      badgeColor: 'blue',
      addedAt: 0,
      kind: 'git'
    }
    const smallRepo: Repo = {
      id: 'small-adaptive-ttl-repo',
      path: '/repos/small-adaptive',
      displayName: 'small',
      badgeColor: 'green',
      addedAt: 0,
      kind: 'git'
    }
    invalidateDetectedWorktreeScanCache(giantRepo.id)
    invalidateDetectedWorktreeScanCache(smallRepo.id)

    let giantScans = 0
    let smallScans = 0
    let giantProbes = 0
    let fingerprintSeq = 0

    createLocalAdminFingerprintVerifier.mockImplementation((repo: Repo) => ({
      ceilingMs: 5 * 60_000,
      probe: async () => {
        if (repo.id === giantRepo.id) {
          giantProbes += 1
        }
        // Simulate another agent moving a ref on every probe.
        fingerprintSeq += 1
        return { fingerprint: `fp-${fingerprintSeq}` }
      }
    }))

    listRepoWorktreesForDetectedScan.mockImplementation(async (repo: Repo) => {
      if (repo.id === giantRepo.id) {
        giantScans += 1
        // Even with a warm 1.5s scan, 2,900 worktrees must not rescan every 5s.
        vi.setSystemTime(Date.now() + 1_500)
        return makeWorktrees(2_900, 'giant', giantScans)
      }
      smallScans += 1
      vi.setSystemTime(Date.now() + 100)
      return makeWorktrees(20, 'small', smallScans)
    })

    // Poll giant repo every 5s for 2 minutes (24 polls). Without adaptive TTL this triggers 24 scans.
    for (let step = 0; step < 24; step += 1) {
      vi.setSystemTime(step * 5_000)
      await listDetectedGitWorktrees(store, giantRepo)
    }
    expect(giantScans).toBe(2)
    expect(giantProbes).toBe(2)

    // Control 1: explicit invalidation (e.g. worktree add/remove) forces an immediate rescan.
    invalidateDetectedWorktreeScanCache(giantRepo.id)
    await listDetectedGitWorktrees(store, giantRepo)
    expect(giantScans).toBe(3)

    // Control 2: small fast repo keeps its exact 5s base TTL and rescans after 6s when refs move.
    vi.setSystemTime(200_000)
    await listDetectedGitWorktrees(store, smallRepo)
    vi.setSystemTime(206_000)
    await listDetectedGitWorktrees(store, smallRepo)
    expect(smallScans).toBe(2)
  })

  it('caps slow runtime scans at the 5-minute reconcile ceiling without raising small-repo base TTL', () => {
    expect(MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS).toBe(WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS)
    const slowGiant = {
      startedAt: 0,
      completedAt: 45_000,
      outcome: { kind: 'rows' as const, worktrees: makeWorktrees(3_000, 'giant', 1) }
    }
    expect(adaptiveWorktreeScanTtlMs(30_000, slowGiant, MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS)).toBe(
      180_000
    )

    const verySlowGiant = {
      startedAt: 0,
      completedAt: 90_000,
      outcome: { kind: 'rows' as const, worktrees: makeWorktrees(3_000, 'giant', 1) }
    }
    expect(adaptiveWorktreeScanTtlMs(30_000, verySlowGiant, MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS)).toBe(
      WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS
    )

    const smallFast = {
      startedAt: 0,
      completedAt: 100,
      outcome: { kind: 'rows' as const, worktrees: makeWorktrees(20, 'small', 1) }
    }
    expect(adaptiveWorktreeScanTtlMs(30_000, smallFast, MAX_ADAPTIVE_RUNTIME_SCAN_TTL_MS)).toBe(
      30_000
    )
  })
})
