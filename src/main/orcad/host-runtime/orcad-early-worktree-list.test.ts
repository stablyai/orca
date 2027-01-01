import { afterEach, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { RepoWorktreeScans } from '../../runtime/workspaces/catalog/repo-worktree-scans'
import { ResolvedWorktreeCatalog } from '../../runtime/workspaces/catalog/resolved-worktree-catalog'
import { RuntimeResolvedWorktreeCache } from '../../runtime/workspaces/catalog/runtime-resolved-worktree-cache'
import { forgetWorktreeCatalogForRepo } from '../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../workspaces/catalog/repo-worktree-catalog-route'
import type * as ResolutionScan from '../../runtime/workspaces/catalog/repo-worktree-resolution-scan'
import { startEarlyRepoWorktreeLists } from './orcad-runtime-attachments'

const scanHarness = vi.hoisted(() => ({
  calls: [] as string[],
  result: { ok: true, worktrees: [] } as ResolutionScan.RuntimeWorktreeScanResult
}))

vi.mock('../../runtime/workspaces/catalog/repo-worktree-resolution-scan', async (orig) => ({
  ...(await orig<typeof ResolutionScan>()),
  scanLocalRepoWorktreesForResolution: async (repoPath: string) => {
    scanHarness.calls.push(repoPath)
    return scanHarness.result
  }
}))

const gitRepo: Repo = {
  id: 'repo-git',
  path: '/work/repo-git',
  displayName: 'repo-git',
  badgeColor: '#000',
  addedAt: 1,
  kind: 'git'
}

const folderRepo: Repo = {
  id: 'repo-folder',
  path: '/work/repo-folder',
  displayName: 'repo-folder',
  badgeColor: '#000',
  addedAt: 2,
  kind: 'folder'
}

function createHarness(initialMeta: Record<string, Partial<WorktreeMeta>>) {
  const events: string[] = []
  const meta = new Map<string, WorktreeMeta>()
  for (const [id, partial] of Object.entries(initialMeta)) {
    const row = mergeWorktreeMetaForWrite(undefined, {
      hostId: LOCAL_EXECUTION_HOST_ID,
      sortOrder: 0,
      ...partial
    })
    if (!partial.instanceId) {
      delete (row as { instanceId?: string }).instanceId
    }
    meta.set(id, row)
  }
  const store = {
    getRepos: () => [gitRepo, folderRepo],
    getRepo: (id: string) => [gitRepo, folderRepo].find((r) => r.id === id),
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
      events.push(`stamp:${target.id}`)
      const row = mergeWorktreeMetaForWrite(meta.get(target.id), {
        hostId: target.hostId,
        instanceId: `inst:${target.id}`,
        sortOrder: 0
      })
      meta.set(target.id, row)
      return row
    },
    adoptWorktreeIdentity: (from: { id: string }, toId: string) => {
      events.push(`adopt:${from.id}->${toId}`)
      const row = meta.get(from.id)
      if (!row) {
        return false
      }
      meta.delete(from.id)
      meta.set(toId, row)
      return true
    },
    getAllWorktreeLineage: () => ({}),
    getAllWorkspaceLineage: () => ({}),
    removeWorktreeLineage: (id: string) => {
      events.push(`prune-lineage:${id}`)
    },
    getFolderWorkspaces: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test store for catalog scans.
  const runtimeStore = store as unknown as Parameters<
    typeof ResolvedWorktreeCatalog.prototype.compute
  > extends never
    ? never
    : ConstructorParameters<typeof RepoWorktreeScans>[0] extends { requireStore(): infer S }
      ? S
      : never
  const host = { getStore: () => runtimeStore, requireStore: () => runtimeStore }
  const repoScans = new RepoWorktreeScans(host)
  const catalog = new ResolvedWorktreeCatalog(host, repoScans, new RuntimeResolvedWorktreeCache())
  const runtime = { parts: { catalog: { repoScans } } } as unknown as Parameters<
    typeof startEarlyRepoWorktreeLists
  >[1]
  return { store, runtime, catalog, events, meta }
}

afterEach(() => {
  vi.restoreAllMocks()
  scanHarness.calls = []
  forgetWorktreeCatalogForRepo(gitRepo.id)
  setWorktreeCatalogRouteResolver(null)
})

it('starts only Git scans early without store writes and reuses the single scan after pane repair', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const nfdId = `${gitRepo.id}::/work/repo-git/cafe\u0301`
  const nfcId = `${gitRepo.id}::/work/repo-git/caf\u00e9`
  const unstampedId = `${gitRepo.id}::/work/repo-git/wt-unstamped`
  const rows: GitWorktreeInfo[] = [
    { path: '/work/repo-git', head: 'h0', branch: 'main', isBare: false, isMainWorktree: true },
    {
      path: '/work/repo-git/caf\u00e9',
      head: 'h1',
      branch: 'cafe',
      isBare: false,
      isMainWorktree: false
    },
    {
      path: '/work/repo-git/wt-unstamped',
      head: 'h2',
      branch: 'u',
      isBare: false,
      isMainWorktree: false
    }
  ]
  scanHarness.result = { ok: true, worktrees: rows }

  const disabled = createHarness({ [nfdId]: { instanceId: 'inst:cafe' } })
  startEarlyRepoWorktreeLists(disabled.store as never, disabled.runtime, false)
  await Promise.resolve()
  expect(scanHarness.calls).toEqual([])

  const h = createHarness({
    [nfdId]: { instanceId: 'inst:cafe' },
    [unstampedId]: {}
  })
  startEarlyRepoWorktreeLists(h.store as never, h.runtime, true)
  await new Promise((resolve) => setTimeout(resolve, 10))
  // Early scan ran once for the Git repo only and wrote nothing before pane repair.
  expect(scanHarness.calls).toEqual([gitRepo.path])
  expect(h.events).toEqual([])

  h.events.push('pane-repair')
  const snap = await h.catalog.snapshot()
  await h.catalog.listRepo(gitRepo)

  expect(scanHarness.calls).toEqual([gitRepo.path])
  expect(snap.worktrees.map((w) => w.id)).toContain(nfcId)
  expect(h.meta.has(nfdId)).toBe(false)
  expect(h.meta.get(unstampedId)?.instanceId).toBe(`inst:${unstampedId}`)
  const repairIndex = h.events.indexOf('pane-repair')
  expect(repairIndex).toBe(0)
  expect(h.events.slice(1)).toContain(`adopt:${nfdId}->${nfcId}`)
  expect(h.events.slice(1)).toContain(`stamp:${unstampedId}`)
})

it('reuses a failed early scan without a second Git try and returns the same stored rows', async () => {
  const storedId = `${gitRepo.id}::/work/repo-git/wt-saved`
  scanHarness.result = { ok: false, worktrees: [], error: new Error('git boom') }

  const early = createHarness({ [storedId]: { instanceId: 'inst:saved' } })
  startEarlyRepoWorktreeLists(early.store as never, early.runtime, true)
  await new Promise((resolve) => setTimeout(resolve, 10))
  const earlyRows = (await early.catalog.snapshot()).worktrees.map((w) => w.id)
  const earlyCalls = [...scanHarness.calls]

  scanHarness.calls = []
  forgetWorktreeCatalogForRepo(gitRepo.id)

  const baseline = createHarness({ [storedId]: { instanceId: 'inst:saved' } })
  const baseRows = (await baseline.catalog.snapshot()).worktrees.map((w) => w.id)
  const baseCalls = [...scanHarness.calls]

  expect(earlyCalls).toEqual([gitRepo.path])
  expect(baseCalls).toEqual([gitRepo.path])
  expect(earlyRows).toEqual(baseRows)
  expect(earlyRows).toEqual([storedId, `${folderRepo.id}::${folderRepo.path}`])
})
