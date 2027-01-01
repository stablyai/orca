import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => ({ deleted: true })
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

const save = vi.fn(async () => {})
beforeEach(() => {
  save.mockClear()
  vi.stubGlobal('window', {
    api: {
      session: { savePureClientDesktopOverlay: save },
      worktrees: { forgetLocal: async () => ({}) }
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
