import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorktreeListing from './worktree-listing'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'

const { readTranslatedWorktreeGraph, annotateSparseCheckoutStatus } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn(),
  annotateSparseCheckoutStatus: vi.fn(
    async (_repoPath: string, worktrees: GitWorktreeInfo[]) => worktrees
  )
}))

vi.mock('./worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))

vi.mock('../../../ipc/worktrees/worktree-remote', () => ({
  notifyWorktreesChanged: vi.fn()
}))

vi.mock('./worktree-listing', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeListing>()
  return {
    ...actual,
    annotateSparseCheckoutStatus
  }
})

import {
  _resetWorktreeScanCacheForTests,
  bumpPreparationWorktreeScanGeneration,
  bumpWorktreeScanGeneration,
  listWorktreeGraph,
  listWorktreeGraphSharedStrict,
  listWorktrees,
  listWorktreesSharedStrict,
  listWorktreesSharedStrictAllowingTrueEmpty
} from './worktree-scan-cache'
import {
  invalidateWorktreeCatalogForRepo,
  onWorktreeCatalogHeadsPatched,
  patchWorktreeCatalogHeads,
  readWorktreeCatalog
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import {
  notifyWatchedWorktreeHeadsPatched,
  setWorktreeCatalogRemoteClientNotifier
} from '../../../ipc/worktrees/listing/watched-worktree-catalog-notification'
import {
  claimWorktreeCatalogHygiene,
  needsWorktreeCatalogHygieneClaim,
  worktreeCatalogHygienePlan
} from '../../../ipc/worktrees/listing/worktree-catalog-observation-hygiene'
import {
  forgetLocalWorktreeMetadataPruneGate,
  isLocalWorktreeMetadataPruneDue
} from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'

// Perf contract for #52168: one raw `git worktree list` per repo across scan kinds and signals,
// HEAD-only moves patch cached catalog rows instead of rescanning, and desktop reuses runtime scans.
describe('worktree scan coalescing & catalog head-patching contract', () => {
  beforeEach(() => {
    _resetWorktreeScanCacheForTests()
    // An earlier OrcaRuntime in this worker may leave its route resolver installed, which skips the scans.
    setWorktreeCatalogRouteResolver(null)
    readTranslatedWorktreeGraph.mockReset()
    annotateSparseCheckoutStatus.mockClear()
  })

  afterEach(() => {
    _resetWorktreeScanCacheForTests()
  })

  it('coalesces concurrent worktree scans across all kinds and AbortSignals into one raw Git scan', async () => {
    let releaseScan!: (rows: GitWorktreeInfo[]) => void
    readTranslatedWorktreeGraph.mockImplementation(
      () =>
        new Promise<GitWorktreeInfo[]>((resolve) => {
          releaseScan = resolve
        })
    )

    const abortedController = new AbortController()
    const liveController = new AbortController()
    const repoPath = '/repos/coalesce-all-kinds'

    const pLenient = listWorktrees(repoPath)
    const pGraph = listWorktreeGraph(repoPath, { includeCreatePreparations: true })
    const pStrict = listWorktreesSharedStrict(repoPath, { signal: liveController.signal })
    const pStrictEmpty = listWorktreesSharedStrictAllowingTrueEmpty(repoPath)
    const pStrictGraph = listWorktreeGraphSharedStrict(repoPath, {
      signal: abortedController.signal
    })

    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)

    // Aborting one caller rejects only that caller without cancelling the shared Git scan.
    abortedController.abort(new Error('caller cancelled'))
    await expect(pStrictGraph).rejects.toThrow('caller cancelled')

    const rows: GitWorktreeInfo[] = [
      {
        path: repoPath,
        head: 'a'.repeat(40),
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      },
      {
        path: `${repoPath}-wt-1`,
        head: 'b'.repeat(40),
        branch: 'refs/heads/feat',
        isBare: false,
        isMainWorktree: false
      }
    ]
    releaseScan(rows)

    const [r1, r2, r3, r4] = await Promise.all([pLenient, pGraph, pStrict, pStrictEmpty])
    expect(r1).toHaveLength(2)
    expect(r2).toHaveLength(2)
    expect(r3).toHaveLength(2)
    expect(r4).toHaveLength(2)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)
  })

  it('still fences post-mutation scans into a fresh generation', async () => {
    const resolvers: ((rows: GitWorktreeInfo[]) => void)[] = []
    readTranslatedWorktreeGraph.mockImplementation(
      () =>
        new Promise<GitWorktreeInfo[]>((resolve) => {
          resolvers.push(resolve)
        })
    )
    const repoPath = '/repos/gen-fence'
    const first = listWorktreeGraphSharedStrict(repoPath)
    bumpWorktreeScanGeneration(repoPath)
    const second = listWorktreeGraphSharedStrict(repoPath)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)

    resolvers[0]([
      {
        path: repoPath,
        head: '1'.repeat(40),
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      }
    ])
    resolvers[1]([
      {
        path: repoPath,
        head: '2'.repeat(40),
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      }
    ])
    expect((await first)[0]?.head).toBe('1'.repeat(40))
    expect((await second)[0]?.head).toBe('2'.repeat(40))
  })

  // Perf contract for #52404: pooled worktree preparations fence raw scans but never rescan the
  // settled visible catalog, so N and 10N background preparations both cost one catalog scan.
  it.each([10, 100])(
    'keeps the visible catalog at one scan across %i preparation-only bumps',
    async (preparations) => {
      readTranslatedWorktreeGraph.mockResolvedValue([])
      const repoPath = `/repos/prep-fence-${preparations}`
      const repo: Repo = {
        id: `prep-fence-repo-${preparations}`,
        path: repoPath,
        displayName: 'prep-fence',
        badgeColor: 'blue',
        addedAt: 0,
        kind: 'git'
      }
      invalidateWorktreeCatalogForRepo(repo.id)
      let catalogScans = 0
      const row = {
        path: repoPath,
        head: '1'.repeat(40),
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      }
      const readVisible = () =>
        readWorktreeCatalog(
          repo,
          'local:default',
          { kind: 'runtime', maxAgeMs: 60_000 },
          {
            scan: async () => {
              catalogScans += 1
              return { kind: 'rows' as const, worktrees: [row] }
            }
          }
        )
      await readVisible()

      for (let i = 0; i < preparations; i++) {
        // An in-flight raw scan still moves to a fresh generation after each preparation mutation.
        const before = listWorktreeGraphSharedStrict(repoPath)
        bumpPreparationWorktreeScanGeneration(repoPath)
        const after = listWorktreeGraphSharedStrict(repoPath)
        await Promise.all([before, after])
        const read = await readVisible()
        expect(read.superseded).toBe(false)
      }

      expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(preparations * 2)
      expect(catalogScans).toBe(1)
    }
  )

  // Perf contract for #52404: a watcher head patch tells clients to refetch but keeps the patched
  // catalog authoritative, so N and 10N HEAD moves still cost the one initial scan.
  it.each([10, 100])(
    'keeps the catalog at one scan across %i watcher head patches',
    async (moves) => {
      const repo: Repo = {
        id: `head-patch-notify-${moves}`,
        path: `/repos/head-patch-notify-${moves}`,
        displayName: 'head-patch-notify',
        badgeColor: 'blue',
        addedAt: 0,
        kind: 'git'
      }
      invalidateWorktreeCatalogForRepo(repo.id)
      let clientRefetches = 0
      setWorktreeCatalogRemoteClientNotifier({
        // Mirrors the runtime: a structural catalog change invalidates the shared owner.
        notifyWorktreeCatalogChangedForRemoteClients: (repoId) =>
          invalidateWorktreeCatalogForRepo(repoId),
        notifyWorktreeHeadsPatchedForRemoteClients: () => {
          clientRefetches += 1
        },
        notifyGitStatusChangedForRemoteClients: () => {}
      })
      let scans = 0
      const read = () =>
        readWorktreeCatalog(
          repo,
          'local:default',
          { kind: 'runtime', maxAgeMs: 60_000 },
          {
            scan: async () => {
              scans += 1
              return {
                kind: 'rows' as const,
                worktrees: [
                  {
                    path: repo.path,
                    head: '0'.repeat(40),
                    branch: 'refs/heads/main',
                    isBare: false,
                    isMainWorktree: true
                  }
                ]
              }
            }
          }
        )
      try {
        await read()
        let last = await read()
        for (let i = 0; i < moves; i++) {
          const head = (i % 2 === 0 ? 'a' : 'b').repeat(40)
          expect(
            patchWorktreeCatalogHeads(repo.id, [
              { worktreePath: repo.path, head, branch: `refs/heads/move-${i}` }
            ])
          ).toBe(true)
          notifyWatchedWorktreeHeadsPatched(repo.id)
          last = await read()
        }
        expect(scans).toBe(1)
        expect(clientRefetches).toBe(moves)
        expect(last.observation?.outcome).toMatchObject({
          kind: 'rows',
          worktrees: [{ branch: `refs/heads/move-${moves - 1}` }]
        })
      } finally {
        setWorktreeCatalogRemoteClientNotifier(null)
      }
    }
  )

  it('queues head patches arriving mid-flight and treats .orca-preparing paths as optional', async () => {
    const repo: Repo = {
      id: 'inflight-head-patch-repo',
      path: '/repos/inflight-head-patch',
      displayName: 'inflight-head-patch',
      badgeColor: 'blue',
      addedAt: 0,
      kind: 'git'
    }
    invalidateWorktreeCatalogForRepo(repo.id)

    let releaseFlight!: (outcome: { kind: 'rows'; worktrees: GitWorktreeInfo[] }) => void
    let scans = 0
    const patchedRepos: string[] = []
    const unsub = onWorktreeCatalogHeadsPatched((id) => patchedRepos.push(id))
    try {
      const firstRead = readWorktreeCatalog(
        repo,
        'local:default',
        { kind: 'runtime', maxAgeMs: 60_000 },
        {
          scan: () => {
            scans += 1
            return new Promise((resolve) => {
              releaseFlight = resolve
            })
          }
        }
      )

      // Patch arrives while the scan flight is in progress, including an optional `.orca-preparing` checkout.
      const queued = patchWorktreeCatalogHeads(repo.id, [
        { worktreePath: repo.path, head: 'a'.repeat(40), branch: 'refs/heads/updated' },
        {
          worktreePath: '/repos/.orca-preparing/123-11111111-1111-4111-8111-111111111111',
          head: 'b'.repeat(40),
          branch: 'refs/heads/prep'
        }
      ])
      expect(queued).toBe(true)

      releaseFlight({
        kind: 'rows',
        worktrees: [
          {
            path: repo.path,
            head: '0'.repeat(40),
            branch: 'refs/heads/main',
            isBare: false,
            isMainWorktree: true
          }
        ]
      })
      const settled = await firstRead
      expect(settled.superseded).toBe(false)
      expect(settled.observation?.outcome).toMatchObject({
        kind: 'rows',
        worktrees: [{ path: repo.path, head: 'a'.repeat(40), branch: 'refs/heads/updated' }]
      })
      expect(patchedRepos).toEqual([repo.id])

      const cachedRead = await readWorktreeCatalog(
        repo,
        'local:default',
        { kind: 'runtime', maxAgeMs: 60_000 },
        {
          scan: async () => {
            scans += 1
            return { kind: 'true-empty' as const }
          }
        }
      )
      expect(scans).toBe(1)
      expect(cachedRead.observation?.outcome).toMatchObject({
        kind: 'rows',
        worktrees: [{ path: repo.path, head: 'a'.repeat(40), branch: 'refs/heads/updated' }]
      })
    } finally {
      unsub()
    }
  })

  it('patches cached catalog heads in place without triggering a rescan and lets desktop reuse runtime scans for hygiene', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-29T00:00:00Z'))
    try {
      const repo: Repo = {
        id: 'patch-and-hygiene-repo',
        path: '/repos/patch-and-hygiene',
        displayName: 'patch',
        badgeColor: 'blue',
        addedAt: 0,
        kind: 'git'
      }
      invalidateWorktreeCatalogForRepo(repo.id)
      forgetLocalWorktreeMetadataPruneGate(repo.id)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(true)

      const fakeExpectation = { repoId: repo.id, candidateIds: new Set<string>() }
      const settings = {}
      let expectationCaptures = 0
      const store = {
        getSettings: () => settings,
        getRepos: () => [repo],
        getAllWorktreeMeta: () => ({}),
        getWorktreeMeta: () => undefined,
        captureNativeLocalWorktreeMetadataScanExpectation: () => {
          expectationCaptures += 1
          return fakeExpectation
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktreeCatalogHygienePlan only calls optional expectation capture on store.
      const typedStore = store as unknown as Store

      let scanCount = 0
      const runtimeScan = async () => {
        scanCount += 1
        return {
          kind: 'rows' as const,
          worktrees: [
            {
              path: repo.path,
              head: '1'.repeat(40),
              branch: 'refs/heads/main',
              isBare: false,
              isMainWorktree: true
            }
          ]
        }
      }

      // 1. Runtime reader runs first with claimsHygiene=false; a second runtime scan reuses the
      //    unclaimed expectation rather than rebuilding worktreeMeta snapshots every poll.
      await readWorktreeCatalog(
        repo,
        'local:default',
        { kind: 'runtime', maxAgeMs: 60_000 },
        { scan: runtimeScan, ...worktreeCatalogHygienePlan(typedStore, repo, {}, false) }
      )
      vi.advanceTimersByTime(61_000)
      await readWorktreeCatalog(
        repo,
        'local:default',
        { kind: 'runtime', maxAgeMs: 60_000 },
        { scan: runtimeScan, ...worktreeCatalogHygienePlan(typedStore, repo, {}, false) }
      )
      expect(scanCount).toBe(2)
      expect(expectationCaptures).toBe(1)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(true)

      // 2. Desktop reader arrives while hygiene is due and reuses runtime's fresh observation (0 extra scan).
      const desktopRead = await readWorktreeCatalog(
        repo,
        'local:default',
        {
          kind: 'desktop',
          maxAgeMs: 60_000,
          needsHygieneClaim: needsWorktreeCatalogHygieneClaim(repo)
        },
        { scan: runtimeScan, ...worktreeCatalogHygienePlan(typedStore, repo, {}, true) }
      )
      expect(scanCount).toBe(2)
      const claim = desktopRead.observation
        ? claimWorktreeCatalogHygiene(desktopRead.observation)
        : null
      expect(claim?.hygieneDue).toBe(true)
      expect(claim?.expectation).toBe(fakeExpectation)
      expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(false)

      // 3. HEAD-only move patches cached rows in place without forcing a rescan.
      const patchedRepos: string[] = []
      const unsub = onWorktreeCatalogHeadsPatched((id) => patchedRepos.push(id))
      try {
        const ok = patchWorktreeCatalogHeads(repo.id, [
          { worktreePath: repo.path, head: '9'.repeat(40), branch: 'refs/heads/feature' }
        ])
        expect(ok).toBe(true)
        expect(patchedRepos).toEqual([repo.id])

        const afterPatch = await readWorktreeCatalog(
          repo,
          'local:default',
          { kind: 'runtime', maxAgeMs: 60_000 },
          { scan: runtimeScan }
        )
        expect(scanCount).toBe(2)
        expect(afterPatch.observation?.outcome).toMatchObject({
          kind: 'rows',
          worktrees: [{ path: repo.path, head: '9'.repeat(40), branch: 'refs/heads/feature' }]
        })

        // 4. Unknown worktree path cannot be patched in place; returns false for fallback invalidation.
        expect(
          patchWorktreeCatalogHeads(repo.id, [
            { worktreePath: '/repos/unknown-wt', head: '8'.repeat(40), branch: 'refs/heads/new' }
          ])
        ).toBe(false)
      } finally {
        unsub()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
