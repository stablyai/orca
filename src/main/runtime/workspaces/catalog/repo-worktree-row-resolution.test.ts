import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { WorktreeCatalogObservation } from '../../../workspaces/catalog/repo-worktree-catalog-observation'
import { scanRepoWorktreeRows, type RepoWorktreeRowDeps } from './repo-worktree-row-resolution'
import type { RuntimeWorktreeScanResult } from './repo-worktree-resolution-scan'
import { runtimeResultForObservation } from './runtime-worktree-catalog-read'
import { resolveScopedWorktreeIdRow } from './scoped-worktree-row-resolution'
import { holdInFlightWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'

const repo: Repo = {
  id: 'repo-orca',
  path: '/work/orca',
  displayName: 'orca',
  badgeColor: '#737373',
  addedAt: 1,
  kind: 'git'
}

function checkout(path: string, branch: string, isMainWorktree = false): GitWorktreeInfo {
  return { path, head: `head-${branch}`, branch, isBare: false, isMainWorktree }
}

function createHarness(options: {
  scanRepo: RepoWorktreeRowDeps['scanRepo']
  getCachedSuccessfulScan?: RepoWorktreeRowDeps['getCachedSuccessfulScan']
  initialMeta?: Record<string, Partial<WorktreeMeta>>
}) {
  const meta = new Map<string, WorktreeMeta>()
  for (const [id, partial] of Object.entries(options.initialMeta ?? {})) {
    meta.set(
      id,
      mergeWorktreeMetaForWrite(undefined, {
        hostId: LOCAL_EXECUTION_HOST_ID,
        instanceId: `instance:${id}`,
        sortOrder: 0,
        ...partial
      })
    )
  }
  const removeWorktreeLineage = vi.fn()
  const store = {
    getRepos: () => [repo],
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getProjects: () => [],
    getSettings: () => ({}),
    getAllWorktreeMeta: () => Object.fromEntries(meta),
    getAllWorktreeMetaForHost: () => Object.fromEntries(meta),
    getWorktreeMeta: (id: string) => meta.get(id),
    getWorktreeMetaForHost: (id: string, hostId: ExecutionHostId) => {
      const row = meta.get(id)
      return row && (!row.hostId || row.hostId === hostId) ? row : undefined
    },
    setWorktreeMeta: (target: { id: string; hostId: ExecutionHostId }) => {
      const row = mergeWorktreeMetaForWrite(meta.get(target.id), {
        hostId: target.hostId,
        instanceId: `instance:${target.id}`,
        sortOrder: 0
      })
      meta.set(target.id, row)
      return row
    },
    getAllWorktreeLineage: () => ({
      [`${repo.id}::/work/orca/wt-a`]: { parentWorktreeId: `${repo.id}::/work/orca` }
    }),
    getAllWorkspaceLineage: () => ({}),
    removeWorktreeLineage
  }
  const deps: RepoWorktreeRowDeps = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only the accessors above.
    store: store as unknown as RepoWorktreeRowDeps['store'],
    scanRepo: options.scanRepo,
    ...(options.getCachedSuccessfulScan
      ? { getCachedSuccessfulScan: options.getCachedSuccessfulScan }
      : {}),
    listFolderWorkspaces: () => []
  }
  return { deps, removeWorktreeLineage }
}

describe('scanRepoWorktreeRows transient failure fallback', () => {
  it('restores last-known cached rows on transient failure without pruning lineage', async () => {
    const cachedWorktrees = [
      checkout('/work/orca', 'refs/heads/main', true),
      checkout('/work/orca/wt-a', 'refs/heads/feat-a')
    ]
    const { deps, removeWorktreeLineage } = createHarness({
      scanRepo: async () => ({ ok: false, worktrees: [] }),
      getCachedSuccessfulScan: () => ({ ok: true, worktrees: cachedWorktrees })
    })

    const scan = await scanRepoWorktreeRows(deps, repo, new Map())
    expect(scan.ok).toBe(false)
    expect(scan.worktrees.map((w) => w.path)).toEqual(['/work/orca', '/work/orca/wt-a'])
    expect(removeWorktreeLineage).not.toHaveBeenCalled()

    const resolved = await resolveScopedWorktreeIdRow(deps, `${repo.id}::/work/orca/wt-a`)
    expect(resolved?.id).toBe(`${repo.id}::/work/orca/wt-a`)
    expect(resolved?.path).toBe('/work/orca/wt-a')
  })

  it('falls back to non-archived stored metadata when no cached scan exists and never resurrects archived or deleted rows', async () => {
    let nextResult: RuntimeWorktreeScanResult = { ok: false, worktrees: [] }
    const { deps } = createHarness({
      scanRepo: async () => nextResult,
      initialMeta: {
        [`${repo.id}::/work/orca`]: {},
        [`${repo.id}::/work/orca/wt-live`]: {},
        [`${repo.id}::/work/orca/wt-archived`]: {
          archivedCheckout: { branch: 'feat-archived', archivedAt: 1 }
        }
      }
    })

    // Transient failure preserves live stored worktrees and omits archived ones.
    const live = await resolveScopedWorktreeIdRow(deps, `${repo.id}::/work/orca/wt-live`)
    expect(live?.path).toBe('/work/orca/wt-live')
    const archived = await resolveScopedWorktreeIdRow(deps, `${repo.id}::/work/orca/wt-archived`)
    expect(archived).toBeNull()

    // Confirmed true-empty repo stays empty and does not resurrect stored rows.
    nextResult = { ok: false, worktrees: [], trueEmpty: true }
    const emptyScan = await scanRepoWorktreeRows(deps, repo, new Map())
    expect(emptyScan.ok).toBe(false)
    expect(emptyScan.worktrees).toEqual([])
    expect(await resolveScopedWorktreeIdRow(deps, `${repo.id}::/work/orca/wt-live`)).toBeNull()

    // Authoritative scan confirming wt-live was removed drops it.
    nextResult = { ok: true, worktrees: [checkout('/work/orca', 'refs/heads/main', true)] }
    expect(await resolveScopedWorktreeIdRow(deps, `${repo.id}::/work/orca/wt-live`)).toBeNull()
    expect((await resolveScopedWorktreeIdRow(deps, `${repo.id}::/work/orca`))?.path).toBe(
      '/work/orca'
    )
  })
})

describe('scanRepoWorktreeRows while a checkout is being created', () => {
  const rows = [
    checkout('/work/orca', 'refs/heads/main', true),
    checkout('/work/orca/wt-new', 'refs/heads/feat-new')
  ]

  it.each([
    [
      'last-good rows of a failed scan',
      { scanRepo: async () => ({ ok: false as const, worktrees: rows }) }
    ],
    [
      'cached rows a failed scan falls back to',
      {
        scanRepo: async () => ({ ok: false as const, worktrees: [] }),
        getCachedSuccessfulScan: () => ({ ok: true as const, worktrees: rows })
      }
    ]
  ])('hides it from the %s', async (_, options) => {
    const release = await holdInFlightWorktreeCreate(repo.id, '/work/orca/wt-new')
    try {
      const { deps } = createHarness(options)
      const scan = await scanRepoWorktreeRows(deps, repo, new Map())
      expect(scan.worktrees.map((w) => w.path)).toEqual(['/work/orca'])
      expect(await resolveScopedWorktreeIdRow(deps, `${repo.id}::/work/orca/wt-new`)).toBeNull()
    } finally {
      release()
    }
  })
})

describe('scanRepoWorktreeRows with no rows to fall back to', () => {
  it('does not read stored rows again when the failed scan already returned them', async () => {
    const { deps } = createHarness({
      scanRepo: async () => ({ ok: false, worktrees: [], storedRows: true })
    })
    const reads = vi.spyOn(deps.store, 'getAllWorktreeMetaForHost')

    const scan = await scanRepoWorktreeRows(deps, repo, new Map(), 1)

    expect(scan.worktrees).toEqual([])
    expect(reads).not.toHaveBeenCalled()
  })
})

describe('runtimeResultForObservation', () => {
  it('distinguishes confirmed true-empty from transient failed observations', () => {
    const base: Omit<WorktreeCatalogObservation, 'outcome'> = {
      startedAt: 1,
      completedAt: 2,
      generation: 0,
      revision: 0,
      adminFingerprint: null,
      startedBy: 'runtime',
      witness: undefined,
      confirmedAt: 2
    }

    const trueEmpty = runtimeResultForObservation({ ...base, outcome: { kind: 'true-empty' } })
    expect(trueEmpty).toEqual({ ok: false, worktrees: [], trueEmpty: true })

    const failed = runtimeResultForObservation({
      ...base,
      outcome: { kind: 'failed', error: new Error('Git command timed out') }
    })
    expect(failed).toEqual({ ok: false, worktrees: [] })
  })
})
