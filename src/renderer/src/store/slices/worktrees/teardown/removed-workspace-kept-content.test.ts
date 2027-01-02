import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

const { toastError, callRuntimeRpc } = vi.hoisted(() => ({
  toastError: vi.fn(),
  callRuntimeRpc: vi.fn(async () => ({ deleted: true }))
}))
vi.mock('sonner', () => ({ toast: { error: toastError, dismiss: vi.fn() } }))
vi.mock('@/runtime/repo-hooks/ensure-hooks-confirmed', async (original) => ({
  ...(await original<object>()),
  ensureHooksApproved: async () => ({ decision: 'run' })
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', async (original) => ({
  ...(await original<object>()),
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc
}))

const ENV = 'server'
const HOST = `runtime:${ENV}` as const
const WORKTREE = 'repo::/srv/feature'
const NESTED = `${WORKTREE}/nested`
const group = {
  id: 'group',
  name: 'group',
  executionHostId: HOST,
  parentGroupId: null,
  parentPath: '/srv',
  createdFrom: 'manual' as const,
  sortOrder: 0,
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}
const folder = {
  id: 'folder',
  projectGroupId: 'group',
  name: 'folder',
  folderPath: '/srv',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}

const refusal =
  'The archive script timed out and Orca could not confirm that its processes stopped. Check them before retrying removal.'
const kept =
  'The archive script timed out and Orca could not confirm that it stopped, so the workspace was kept. Check for running processes, then try again.'
const save = vi.fn(async () => {})
beforeEach(() => {
  save.mockClear()
  toastError.mockClear()
  vi.stubGlobal('window', {
    api: {
      session: { savePureClientDesktopOverlay: save },
      folderWorkspaces: {
        delete: async () => {
          throw new Error(
            `Error invoking remote method 'folderWorkspaces:delete': Error: ${refusal}`
          )
        }
      },
      worktrees: {
        remove: async () => {
          throw new Error(refusal)
        },
        forgetLocal: async () => ({})
      }
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
})
afterEach(() => vi.unstubAllGlobals())

type Store = ReturnType<typeof createTestStore>
it.each([
  [
    'a worktree of a server that is away',
    [WORKTREE],
    (store: Store) =>
      store
        .getState()
        .removeWorktree({ id: WORKTREE, executionHostId: HOST, checkoutId: null }, false, {
          mode: 'forget-local'
        })
  ],
  [
    'a worktree with the ones nested in it',
    [WORKTREE, NESTED],
    (store: Store) =>
      store
        .getState()
        .removeWorktree({ id: WORKTREE, executionHostId: HOST, checkoutId: null }, true, {
          mode: 'forget-local',
          approvedNestedWorktrees: [
            { path: '/srv/feature/nested', head: 'a', branch: 'nested' },
            { path: '/srv/feature', head: 'b', branch: 'feature' }
          ]
        })
  ],
  [
    'a folder workspace',
    ['folder:folder'],
    (store: Store) =>
      store
        .getState()
        .deleteFolderWorkspace('folder', { executionHostId: HOST, remove: async () => true })
  ],
  [
    'a project group with its folder workspaces',
    ['folder:folder'],
    (store: Store) => store.getState().deleteProjectGroup('group', { hostId: HOST })
  ]
])('tells main that the user removed %s', async (_name, keys, remove) => {
  const store = createTestStore()
  seedStore(store, {
    runtimeEnvironments: [runtimeEnvironment(ENV, 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    repos: [
      {
        id: 'repo',
        path: '/srv/repo',
        displayName: 'repo',
        badgeColor: '',
        addedAt: 0,
        executionHostId: HOST
      }
    ],
    worktreesByRepo: {
      repo: [makeWorktree({ id: WORKTREE, repoId: 'repo', path: '/srv/feature', hostId: HOST })]
    },
    projectGroups: [group],
    folderWorkspaces: [folder]
  })
  await remove(store)
  expect(save).toHaveBeenCalledWith(ENV, { workspacesRemoved: keys })
})

it.each(['local', 'wsl', 'paired'])(
  'explains why Delete Anyway kept the %s folder without offering another waiver',
  async (route) => {
    const store = createTestStore()
    const executionHostId = route === 'paired' ? HOST : 'local'
    const workspace =
      route === 'wsl'
        ? { ...folder, folderPath: String.raw`\\wsl.localhost\Ubuntu\home\project` }
        : folder
    seedStore(store, {
      runtimeEnvironments: [runtimeEnvironment(ENV, 'r1', 1)],
      runtimeEnvironmentCatalogHydrated: true,
      projectGroups: [{ ...group, executionHostId }],
      folderWorkspaces: [workspace]
    })
    if (route === 'paired') {
      callRuntimeRpc.mockRejectedValueOnce(
        new RuntimeRpcCallError({
          id: 'rpc',
          ok: false,
          error: { code: 'runtime_error', message: refusal }
        })
      )
    }
    expect(
      await store
        .getState()
        .deleteFolderWorkspace('folder', { executionHostId, allowFailedArchiveHook: true })
    ).toBe(false)
    expect(store.getState().folderWorkspaces).toEqual([workspace])
    expect(toastError).toHaveBeenCalledOnce()
    const [title, notice] = toastError.mock.calls[0]
    expect(title.props).toEqual({ worktreeName: 'folder' })
    expect(notice.duration).toBe(Infinity)
    expect(notice.description.props).toMatchObject({
      description: kept,
      canWaiveArchiveHook: false
    })
  }
)

it('returns the same refusal for a Git worktree after Delete Anyway', async () => {
  const store = createTestStore()
  seedStore(store, {
    repos: [{ id: 'repo', path: '/srv/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }],
    worktreesByRepo: {
      repo: [makeWorktree({ id: WORKTREE, repoId: 'repo', path: '/srv/feature', hostId: 'local' })]
    }
  })
  expect(
    await store
      .getState()
      .removeWorktree({ id: WORKTREE, executionHostId: 'local', checkoutId: null }, false, {
        allowFailedArchiveHook: true
      })
  ).toMatchObject({ ok: false, error: kept })
  expect(Object.values(store.getState().deleteStateByWorktreeId)).toEqual([
    expect.objectContaining({ error: kept, canForceDelete: false })
  ])
  expect(
    Object.values(store.getState().deleteStateByWorktreeId)[0].canWaiveArchiveHook
  ).toBeUndefined()
})
