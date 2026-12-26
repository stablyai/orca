import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import {
  resolveRepoWorktreeRows,
  scanRepoWorktreeRows,
  type RepoWorktreeRowDeps
} from './repo-worktree-row-resolution'
import type { RuntimeWorktreeScanResult } from './repo-worktree-resolution-scan'
import { resolveScopedWorktreeIdRow } from './scoped-worktree-row-resolution'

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
  return { deps, removeWorktreeLineage, meta }
}

it('admits only an unambiguous local macOS spelling without migrating the stored identity', async () => {
  const stored = 'repo-orca::/work/cafe\u0301'
  const worktrees = [checkout('/work/café', 'refs/heads/feature')]
  const { deps, meta } = createHarness({
    scanRepo: async () => ({ ok: true, worktrees }),
    initialMeta: { [stored]: { instanceId: 'original', projectId: 'project' } }
  })
  deps.readOnlyAdmission = true
  const resolve = (target = repo) =>
    resolveRepoWorktreeRows(deps, target, Object.fromEntries(meta), new Map())
  const platform = process.platform
  try {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    expect((await resolve())[0].instanceId).toBeUndefined()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    expect((await resolve({ ...repo, connectionId: 'remote' }))[0].instanceId).toBeUndefined()
    expect((await resolve())[0]).toMatchObject({
      id: stored,
      instanceId: 'original',
      projectId: 'project'
    })
    expect([...meta.keys()]).toEqual([stored])
    worktrees.push(checkout('/work/cafe\u0301', 'refs/heads/other'))
    expect((await resolve())[0].instanceId).toBeUndefined()
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  }
})

it('stores no record for a prunable registration, and keeps the record of a checkout that turned prunable', async () => {
  const otherHost = '/work/orca/.git/worktrees/sockeye/C:/Users/me/orca/sockeye'
  let worktrees: GitWorktreeInfo[] = [
    checkout('/work/orca', 'refs/heads/main', true),
    checkout('/drive/wt-a', 'refs/heads/feat-a'),
    { ...checkout(otherHost, ''), prunable: true }
  ]
  const { deps, meta } = createHarness({ scanRepo: async () => ({ ok: true, worktrees }) })
  const resolveAll = () => resolveRepoWorktreeRows(deps, repo, Object.fromEntries(meta), new Map())
  const storedIds = [`${repo.id}::/work/orca`, `${repo.id}::/drive/wt-a`]

  expect(await resolveAll()).toHaveLength(3)
  expect([...meta.keys()]).toEqual(storedIds)

  worktrees = worktrees.map((row) => (row.isMainWorktree ? row : { ...row, prunable: true }))
  const unplugged = (await resolveAll()).find((row) => row.path === '/drive/wt-a')
  expect(unplugged?.instanceId).toBe(`instance:${repo.id}::/drive/wt-a`)
  expect([...meta.keys()]).toEqual(storedIds)
})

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
