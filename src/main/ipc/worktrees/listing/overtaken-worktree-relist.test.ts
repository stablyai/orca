import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'

const { readTranslatedWorktreeGraph } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn()
}))

vi.mock('../../../git/worktrees/catalog/worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))
// Fixture paths do not exist; the admin fingerprint would only time out against them.
vi.mock('../../../runtime/workspaces/catalog/repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier: () => undefined
}))

import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { RepoWorktreeScans } from '../../../runtime/workspaces/catalog/repo-worktree-scans'
import { RuntimeManagedWorktreeQueries } from '../../../runtime/workspaces/catalog/runtime-managed-worktree-queries'
import { invalidateDetectedWorktreeScanCache } from '../../../workspaces/catalog/detected-worktree-scan-cache'
import { listDetectedWorktreesForCapturedRepo } from './detected-provider-listing'
import { setWslStoppedWorktreeRescanNotifier } from './wsl-stopped-worktree-listing'

const repo: Repo = {
  id: 'new-project',
  path: '/repos/new',
  displayName: 'new',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}
const store = partialRuntimeStore({
  getProjects: () => [],
  getRepos: () => [repo],
  getRepo: () => repo,
  getAllWorktreeMeta: () => ({}),
  getProjectHostSetups: () => []
})
const list = async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads repos and worktree meta, which this store fake serves.
  const listing = listDetectedWorktreesForCapturedRepo(store as unknown as Store, repo, () => true)
  await vi.advanceTimersByTimeAsync(2_000)
  return listing
}
const HOUR = 60 * 60_000
const relist = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  relist.mockReset()
  readTranslatedWorktreeGraph.mockImplementation(async () => {
    invalidateDetectedWorktreeScanCache(repo.id)
    return []
  })
})
afterEach(() => {
  setWslStoppedWorktreeRescanNotifier(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('asks for one more listing once a repo whose changes overtook every scan is quiet', async () => {
  setWslStoppedWorktreeRescanNotifier(relist)
  expect(await list()).toBeNull()
  for (let second = 0; second < 30; second += 1) {
    invalidateDetectedWorktreeScanCache(repo.id)
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(relist).not.toHaveBeenCalled()

  relist.mockImplementation(() => void list())
  await vi.advanceTimersByTimeAsync(24 * HOUR)
  expect(relist).toHaveBeenCalledOnce()
})

it('tells the clients of a server whose listing was overtaken', async () => {
  const queries = new RuntimeManagedWorktreeQueries({
    getStore: () => store,
    listResolved: async () => [],
    resolveRepo: async () => repo,
    selectRepos: async () => [repo],
    scanRepo: (row) => scans.list(row),
    events: () => ({ notifyWorktreesChanged: relist }),
    listKnownHostIds: () => []
  })
  const scans = new RepoWorktreeScans({ getStore: () => store, requireStore: () => store })
  const listing = queries.listDetected(repo)
  await vi.advanceTimersByTimeAsync(24 * HOUR)
  expect(await listing).toMatchObject({ authoritative: false })
  expect(relist.mock.calls).toEqual([[repo.id, { invalidateGitScans: false }]])
})
