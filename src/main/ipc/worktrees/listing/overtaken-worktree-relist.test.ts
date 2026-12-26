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
let isChanging: boolean
let relists: number

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  isChanging = true
  relists = 0
  readTranslatedWorktreeGraph.mockImplementation(async () => {
    if (isChanging) {
      invalidateDetectedWorktreeScanCache(repo.id)
    }
    return []
  })
})
afterEach(() => {
  setWslStoppedWorktreeRescanNotifier(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('asks the window to list again once scans that kept being overtaken gave it nothing', async () => {
  setWslStoppedWorktreeRescanNotifier(() => (relists += 1))
  expect(await list()).toBeNull()
  isChanging = false
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(relists).toBe(1)
  expect(await list()).toMatchObject({ authoritative: true })
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(relists).toBe(1)
})

it('stops asking when the scans never settle', async () => {
  setWslStoppedWorktreeRescanNotifier(() => {
    relists += 1
    void list()
  })
  await list()
  await vi.advanceTimersByTimeAsync(24 * HOUR)
  expect(relists).toBe(3)
})
