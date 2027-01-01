import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultNotificationSettings } from '#shared/notifications/notification-settings-defaults'
import { getDefaultUIState } from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '#shared/worktree/metadata/meta-persisted-defaults'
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
import { isWorkspaceNotificationMuted } from '../../../runtime/push/notifications/workspace-notification-mute'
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
    selectRepos: () => [repo],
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

it('keeps the host scan interval without dropping the hidden workspace filter for phone alerts', async ({
  onTestFinished
}) => {
  vi.stubEnv('ORCA_WORKTREE_SCAN_INTERVAL_MS', '120000')
  vi.resetModules()
  onTestFinished(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })
  const { RepoWorktreeScans: HostScans } =
    await import('../../../runtime/workspaces/catalog/repo-worktree-scans')
  const ui = getDefaultUIState()
  const hostStore = {
    ...store,
    getUI: () => ui,
    getSettings: () => ({
      ...store.getSettings(),
      notifications: { ...getDefaultNotificationSettings(), notifyHiddenWorkspaces: false }
    }),
    getWorktreeMeta: () => ({
      ...WORKTREE_META_PERSISTED_DEFAULTS,
      displayName: 'new',
      comment: '',
      isUnread: false,
      sortOrder: 0,
      lastActivityAt: 0
    })
  }
  const scans = new HostScans({ getStore: () => hostStore, requireStore: () => hostStore })
  const row = {
    path: repo.path,
    branch: 'refs/heads/main',
    head: 'a'.repeat(40),
    isBare: false,
    isMainWorktree: true
  }
  readTranslatedWorktreeGraph.mockResolvedValue([row])
  expect(await scans.list(repo)).toMatchObject({ ok: true, worktrees: [row] })

  const changed = { ...row, branch: 'refs/heads/topic' }
  readTranslatedWorktreeGraph.mockResolvedValue([changed])
  await vi.advanceTimersByTimeAsync(119_000)
  expect(await scans.list(repo)).toMatchObject({ ok: true, worktrees: [row] })
  expect(scans.cachedSuccess(repo, 'notification')).toBeUndefined()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await scans.list(repo)).toMatchObject({ ok: true, worktrees: [changed] })

  // With no resolved rows after a sort, the phone filter needs fresh Git evidence.
  ui.hideDetachedHeadWorkspaces = true
  readTranslatedWorktreeGraph.mockResolvedValue([{ ...changed, branch: '' }])
  await vi.advanceTimersByTimeAsync(31_000)
  await scans.list(repo)
  expect(
    isWorkspaceNotificationMuted(
      {
        store: hostStore,
        resolvedWorktrees: null,
        cachedGitRows: (registered) => scans.cachedSuccess(registered, 'notification')?.worktrees
      },
      `${repo.id}::${repo.path}`
    )
  ).toBe(true)
})
