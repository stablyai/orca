// Perf contract: missing/deleted repo paths (ENOENT) and timing-out giant repos must back off
// exponentially in RuntimeWorkspaceRepoScanRefresh instead of re-spawning git every 30s,
// while explicit invalidations still re-probe immediately.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorktreeListingModule from '../../../git/worktrees/catalog/worktree-listing'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Repo } from '../../../../shared/repository/repo-types'

const { readTranslatedWorktreeGraph, createLocalAdminFingerprintVerifier } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn(),
  createLocalAdminFingerprintVerifier: vi.fn(() => undefined)
}))

vi.mock('../../../git/worktrees/catalog/worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))
vi.mock('../../../git/worktrees/catalog/worktree-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeListingModule>()),
  annotateSparseCheckoutStatus: async (_repoPath: string, worktrees: GitWorktreeInfo[]) => worktrees
}))
vi.mock('./repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier
}))

import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { _resetWorktreeScanCacheForTests } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

let nextRepoId = 0
function makeRepo(): Repo {
  nextRepoId += 1
  return {
    id: `backoff-repo-${nextRepoId}`,
    path: `/private/tmp/deleted-repo-${nextRepoId}`,
    displayName: `deleted-repo-${nextRepoId}`,
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
}

describe('runtime worktree scan failure backoff performance contract', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    _resetWorktreeScanCacheForTests()
    readTranslatedWorktreeGraph.mockReset()
  })

  afterEach(() => {
    setWorktreeCatalogRouteResolver(null)
    vi.useRealTimers()
    _resetWorktreeScanCacheForTests()
  })

  it('exponentially backs off repeated ENOENT scans and resets immediately on explicit invalidation', async () => {
    const repo = makeRepo()
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      setWorktreeMeta: (_target, patch) => mergeWorktreeMetaForWrite(undefined, patch)
    })
    const runtime = new OrcaRuntimeService(store)
    const enoent = Object.assign(new Error(`ENOENT: ${repo.path}`), { code: 'ENOENT' })
    readTranslatedWorktreeGraph.mockRejectedValue(enoent)

    // Poll every 35s over 10 minutes (18 polls). Without backoff this spawns 18 git calls.
    for (let step = 0; step < 18; step += 1) {
      vi.setSystemTime(1_000_000 + step * 35_000)
      await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
    }
    // Backoff schedule: 0s (1st, +60s) -> 70s (2nd, +120s) -> 210s (3rd, +240s) -> 455s (4th, +480s).
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(4)

    // Explicit invalidation clears backoff immediately so a re-appearing repo recovers at once.
    readTranslatedWorktreeGraph.mockResolvedValueOnce([
      {
        path: repo.path,
        head: 'a'.repeat(40),
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      }
    ])
    runtime.invalidateWorktreeCatalog(repo.id)
    const recovered = await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(5)
    expect(recovered.worktrees).toHaveLength(1)
  })

  it('backs off timing-out giant repo scans based on duration and consecutive failures', async () => {
    const repo = makeRepo()
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      setWorktreeMeta: (_target, patch) => mergeWorktreeMetaForWrite(undefined, patch)
    })
    const runtime = new OrcaRuntimeService(store)
    readTranslatedWorktreeGraph.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 30_000)
      throw new GitCommandTimeoutError(30_000)
    })

    // First timeout (30s duration) backs off 4 * 30s = 120s; second backs off 240s.
    await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 60_000)
    await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 65_000)
    await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)

    vi.setSystemTime(Date.now() + 180_000)
    await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)
  })
})
