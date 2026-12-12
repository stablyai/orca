import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { ProjectHostSetup } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { WorktreeCatalogObservation } from '../../../workspaces/catalog/repo-worktree-catalog-observation'
import {
  resolveRepoWorktreeRows,
  scanRepoWorktreeRows,
  type RepoWorktreeRowDeps
} from './repo-worktree-row-resolution'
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

function readySetup(id: string, projectId: string): ProjectHostSetup {
  return {
    id,
    projectId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    repoId: repo.id,
    path: repo.path,
    displayName: repo.displayName,
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1
  }
}

function createHarness(options: {
  scanRepo: RepoWorktreeRowDeps['scanRepo']
  getCachedSuccessfulScan?: RepoWorktreeRowDeps['getCachedSuccessfulScan']
  initialMeta?: Record<string, Partial<WorktreeMeta>>
  setups?: readonly ProjectHostSetup[]
  ambiguousIds?: readonly string[]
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
    setWorktreeMeta: (
      target: { id: string; hostId: ExecutionHostId },
      updates: Partial<WorktreeMeta> = {}
    ) => {
      const existing = meta.get(target.id)
      if (options.ambiguousIds?.includes(target.id) && updates.instanceId === undefined) {
        throw new Error('Worktree identity is ambiguous for this host and locator.')
      }
      const row = mergeWorktreeMetaForWrite(existing, {
        hostId: target.hostId,
        instanceId: existing?.instanceId ?? `instance:${target.id}`,
        sortOrder: existing?.sortOrder ?? 0,
        ...updates
      })
      meta.set(target.id, row)
      return row
    },
    getProjectHostSetups: () => [...(options.setups ?? [])],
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

describe('stampRepoWorktreeRows project host setup ownership', () => {
  const mainId = `${repo.id}::/work/orca`

  function listedMain() {
    return {
      scanRepo: async () => ({
        ok: true,
        worktrees: [checkout('/work/orca', 'refs/heads/main', true)]
      })
    }
  }

  it('backfills project and setup ids from the one ready host setup and keeps the instance id', async () => {
    const { deps } = createHarness({
      ...listedMain(),
      setups: [readySetup('setup-1', 'project-1')],
      initialMeta: {
        [mainId]: { instanceId: 'keep-me', displayName: 'Main checkout', displayNameIsPinned: true }
      }
    })

    const row = await resolveScopedWorktreeIdRow(deps, mainId)
    const saved = deps.store.getWorktreeMeta(mainId)

    expect(row?.id).toBe(mainId)
    expect(row?.projectId).toBe('project-1')
    expect(row?.projectHostSetupId).toBe('setup-1')
    expect(row?.instanceId).toBe('keep-me')
    expect(saved?.projectId).toBe('project-1')
    expect(saved?.projectHostSetupId).toBe('setup-1')
    expect(saved?.instanceId).toBe('keep-me')
    expect(saved?.displayName).toBe('Main checkout')
  })

  it('does not replace a worktree that already names a different host setup', async () => {
    const { deps } = createHarness({
      ...listedMain(),
      setups: [readySetup('setup-1', 'project-1')],
      initialMeta: {
        [mainId]: {
          instanceId: 'keep-me',
          projectId: 'other-project',
          projectHostSetupId: 'other-setup'
        }
      }
    })

    const row = await resolveScopedWorktreeIdRow(deps, mainId)

    expect(row?.id).toBe(mainId)
    expect(row?.projectId).toBe('other-project')
    expect(row?.projectHostSetupId).toBe('other-setup')
    expect(row?.instanceId).toBe('keep-me')
  })

  it('leaves ownership empty when two persisted setups match the same host', async () => {
    const { deps } = createHarness({
      ...listedMain(),
      setups: [readySetup('setup-1', 'project-1'), readySetup('setup-2', 'project-2')],
      initialMeta: { [mainId]: { instanceId: 'keep-me' } }
    })

    const row = await resolveScopedWorktreeIdRow(deps, mainId)

    expect(row?.id).toBe(mainId)
    expect(row?.projectId).toBeUndefined()
    expect(row?.projectHostSetupId).toBeUndefined()
    expect(deps.store.getWorktreeMeta(mainId)?.instanceId).toBe('keep-me')
  })

  it('does not rewrite a row owned by another host when this repo has one owner', async () => {
    const { deps } = createHarness({
      ...listedMain(),
      setups: [readySetup('setup-1', 'project-1')],
      initialMeta: {
        [mainId]: {
          hostId: 'ssh:other',
          instanceId: 'keep-me',
          displayName: 'Remote checkout',
          displayNameIsPinned: true
        }
      }
    })

    const row = await resolveScopedWorktreeIdRow(deps, mainId)
    const saved = deps.store.getWorktreeMeta(mainId)

    expect(row?.id).toBe(mainId)
    expect(saved?.hostId).toBe('ssh:other')
    expect(saved?.instanceId).toBe('keep-me')
    expect(saved?.displayName).toBe('Remote checkout')
    expect(saved?.projectId).toBeUndefined()
    expect(saved?.projectHostSetupId).toBeUndefined()
    expect(row?.instanceId).toBe('keep-me')
    expect(row?.projectId).toBeUndefined()
  })

  it('keeps the listing when an owned row has an ambiguous identity alias', async () => {
    const otherId = `${repo.id}::/work/orca/wt-a`
    const { deps } = createHarness({
      scanRepo: async () => ({
        ok: true,
        worktrees: [
          checkout('/work/orca', 'refs/heads/main', true),
          checkout('/work/orca/wt-a', 'refs/heads/feat-a')
        ]
      }),
      setups: [readySetup('setup-1', 'project-1')],
      ambiguousIds: [mainId],
      initialMeta: {
        [mainId]: {
          instanceId: 'keep-me',
          displayName: 'Main checkout',
          displayNameIsPinned: true
        },
        [otherId]: { instanceId: 'other-me', displayName: 'Feature' }
      }
    })

    const rows = await resolveRepoWorktreeRows(
      deps,
      repo,
      deps.store.getAllWorktreeMeta(),
      new Map()
    )
    const ambiguous = rows.find((row) => row.id === mainId)
    const other = rows.find((row) => row.id === otherId)
    const saved = deps.store.getWorktreeMeta(mainId)

    expect(ambiguous?.id).toBe(mainId)
    expect(ambiguous?.instanceId).toBe('keep-me')
    expect(ambiguous?.displayName).toBe('Main checkout')
    expect(ambiguous?.projectId).toBeUndefined()
    expect(ambiguous?.projectHostSetupId).toBeUndefined()
    expect(saved?.instanceId).toBe('keep-me')
    expect(saved?.displayName).toBe('Main checkout')
    expect(saved?.projectId).toBeUndefined()
    expect(saved?.projectHostSetupId).toBeUndefined()
    expect(other?.instanceId).toBe('other-me')
    expect(other?.projectId).toBe('project-1')
    expect(other?.projectHostSetupId).toBe('setup-1')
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
