import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorktreeListing from './worktree-listing'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { Repo } from '../../../../shared/repository/repo-types'

const { readTranslatedWorktreeGraph, annotateSparseCheckoutStatus } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn(),
  annotateSparseCheckoutStatus: vi.fn(
    async (_repoPath: string, worktrees: GitWorktreeInfo[]) => worktrees
  )
}))

vi.mock('./worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))

vi.mock('../../../workspaces/catalog/worktree-change-notifications', () => ({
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
  bumpWorktreeScanGeneration,
  listWorktreeGraph,
  listWorktreeGraphSharedStrict,
  listWorktrees,
  listWorktreesSharedStrict,
  listWorktreesSharedStrictAllowingTrueEmpty
} from './worktree-scan-cache'
import {
  invalidateWorktreeCatalogForRepo,
  patchWorktreeCatalogHeads,
  readWorktreeCatalog
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import {
  notifyWatchedWorktreeHeadsPatched,
  setWorktreeCatalogRemoteClientNotifier
} from '../../../workspaces/catalog/watched-worktree-catalog-notification'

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

  // Perf contract for #52404: a watcher head patch (including a hidden spare's tip refresh) tells
  // clients to refetch but keeps the patched catalog authoritative, so N and 10N moves cost one scan.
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
        workspaceChanges: {
          // Mirrors the runtime: a structural catalog change invalidates the shared owner.
          notifyWorktreeCatalogChangedForRemoteClients: (repoId) =>
            invalidateWorktreeCatalogForRepo(repoId),
          notifyWorktreeHeadsPatchedForRemoteClients: () => {
            clientRefetches += 1
          },
          notifyGitStatusChangedForRemoteClients: () => {}
        },
        projects: { enrichMissingRepoGitRemoteIdentities: () => {} }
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
              { worktreePath: repo.path, head, branch: `refs/heads/move-${i}` },
              // A spare checkout's tip refresh moves a hidden row the catalog never lists.
              {
                worktreePath: `/repos/.orca-preparing/123-11111111-1111-4111-8111-11111111111${i % 10}`,
                head,
                branch: null
              }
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
})
