import { resolve } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { StatsCollector } from '../../stats/collector'
import type { Repo } from '../../../shared/repository/repo-types'

const mocks = vi.hoisted(() => {
  const liveWorktreePaths: string[] = []
  return {
    catalogHasPath: true,
    listingFails: false,
    liveWorktreePaths,
    keepsDistrosStopped: new Array<unknown>(),
    createHostedReview: vi.fn(),
    createStackedHostedReview: vi.fn()
  }
})

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../workspaces/catalog/repo-worktrees', () => ({
  isLocalPathInCurrentWorktreeCatalog: () => mocks.catalogHasPath,
  // Mirrors the real listing: a failed scan rejects when strict and reads as no worktrees otherwise.
  listRepoWorktreeGraph: async (
    _repo: unknown,
    options: { keepDistrosStopped?: boolean } | undefined,
    listing?: { strict?: boolean }
  ) => {
    mocks.keepsDistrosStopped.push(options?.keepDistrosStopped)
    if (mocks.listingFails) {
      if (listing?.strict) {
        throw new Error('git worktree list timed out')
      }
      return []
    }
    return mocks.liveWorktreePaths.map((path) => ({ path }))
  }
}))
vi.mock('../../wsl/filesystem/wsl-path-blocked-distro', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  blockedWslDistroForPath: async (path: string) =>
    path === STOPPED_WORKTREE ? { distro: 'Ubuntu', state: 'stopped' } : null
}))
vi.mock('../../workspaces/authorized-roots/registered-worktree-roots-cache', () => ({
  resolveRegisteredWorktreePath: async (path: string) => resolve(path)
}))
vi.mock('../../source-control/hosted-review-creation', () => ({
  createHostedReview: mocks.createHostedReview,
  getHostedReviewCreationEligibility: async () => ({ canCreate: true })
}))
vi.mock('../../source-control/stacked-hosted-review-creation', () => ({
  createStackedHostedReview: mocks.createStackedHostedReview
}))

import { registerHostedReviewHandlers } from './hosted-review'

const REPO: Repo = {
  id: 'repo-1',
  path: resolve('/repos/app'),
  displayName: 'app',
  badgeColor: '#000000',
  addedAt: 0
}
const WORKTREE = resolve('/repos/app-feature')

const STOPPED_WORKTREE = '\\\\wsl.localhost\\Ubuntu\\home\\topic'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers ignore the event.
const EVENT = {} as IpcMainInvokeEvent

function register(): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create paths read only repos and settings.
  const store = {
    getRepo: (id: string) => (id === REPO.id ? REPO : undefined),
    getRepos: () => [REPO],
    getSettings: () => ({})
  } as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers call only hasCountedPR and record.
  const stats = { hasCountedPR: () => true, record: vi.fn() } as unknown as StatsCollector
  registerHostedReviewHandlers(store, stats, ipc)
  return handlers
}

const createArgs = {
  repoPath: REPO.path,
  repoId: REPO.id,
  worktreePath: WORKTREE,
  provider: 'github',
  base: 'main',
  title: 'Change'
}

beforeEach(() => {
  mocks.catalogHasPath = true
  mocks.listingFails = false
  mocks.liveWorktreePaths = []
  mocks.keepsDistrosStopped.length = 0
  mocks.createHostedReview.mockReset().mockResolvedValue({ ok: false, code: 'validation' })
  mocks.createStackedHostedReview.mockReset().mockResolvedValue({ ok: false, code: 'validation' })
})

// A cached catalog row may outlive the Git worktree at that path; creating a review must not trust it.
it.each(['hostedReview:create', 'hostedReview:createStacked'])(
  '%s refuses a path Git no longer lists for the repo, even while the catalog still has it',
  async (channel) => {
    const handler = register().get(channel)!
    await expect(handler(EVENT, createArgs)).rejects.toThrow(
      'Access denied: worktree does not belong to repository'
    )
    expect(mocks.createHostedReview).not.toHaveBeenCalled()
    expect(mocks.createStackedHostedReview).not.toHaveBeenCalled()
  }
)

it('starts no stopped distro to say whether a review can be created, unless the user asked', async () => {
  mocks.catalogHasPath = false
  mocks.liveWorktreePaths = [WORKTREE, resolve(STOPPED_WORKTREE)]
  const check = register().get('hostedReview:getCreationEligibility')!
  const args = { repoPath: REPO.path, repoId: REPO.id, branch: 'topic', worktreePath: WORKTREE }
  await check(EVENT, args)
  await check(EVENT, { ...args, wakeWslDistro: true })
  expect(mocks.keepsDistrosStopped).toEqual([true, undefined])

  const inStoppedDistro = { ...args, worktreePath: STOPPED_WORKTREE }
  await expect(check(EVENT, inStoppedDistro)).rejects.toThrow('Ubuntu')
  await check(EVENT, { ...inStoppedDistro, wakeWslDistro: true })
})
