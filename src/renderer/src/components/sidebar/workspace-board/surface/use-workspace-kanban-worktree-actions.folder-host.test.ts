// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { makeProjectGroup } from '../../workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { buildWorktreeManualOrderCatalog } from '../../worktree-list/drag/worktree-manual-order-catalog'
import { useWorkspaceKanbanWorktreeActions } from './use-workspace-kanban-worktree-actions'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc
}))
vi.mock('@/store/slices/worktrees/metadata/worktree-meta-persist', () => ({
  persistWorktreeMeta: vi.fn(async () => {})
}))

const REMOTE = 'runtime:env-1'

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('saves each host its own rank when a dense drop reindexes same-id folder copies', async () => {
  const card = (id: string, workspaceStatus: string, manualOrder: number) =>
    makeWorktree({ id, repoId: 'repo', hostId: 'local', workspaceStatus, manualOrder })
  // No double lies between A and B, so dropping X there reindexes every known card.
  const a = card('repo::/a', 'todo', 1 + Number.EPSILON)
  const b = card('repo::/b', 'todo', 1)
  const x = card('repo::/x', 'in-progress', 0.75)
  const worktrees = [a, b, x]
  const localCopy = makeFolderWorkspace({
    id: 'shared',
    executionHostId: 'local',
    manualOrder: 0.5
  })
  const remoteCopy = makeFolderWorkspace({
    id: 'shared',
    executionHostId: REMOTE,
    manualOrder: 0.25
  })
  const saved = {
    local: vi.fn(async ({ updates }: { updates: object }) => ({ ...localCopy, ...updates })),
    remote: vi.fn((updates: object) => ({ folderWorkspace: { ...remoteCopy, ...updates } }))
  }
  vi.stubGlobal('api', { folderWorkspaces: { update: saved.local } })
  callRuntimeRpc.mockImplementation(async (_target, _method, params) =>
    saved.remote(params.updates)
  )
  const group = { ...makeProjectGroup(), id: 'group-1' }
  const folderWorkspaces = [localCopy, remoteCopy]
  useAppStore.setState({
    repos: [],
    projectGroups: [
      { ...group, executionHostId: 'local' },
      { ...group, executionHostId: REMOTE }
    ],
    worktreesByRepo: { repo: worktrees },
    folderWorkspaces
  })

  const state = useAppStore.getState()
  const keys = (rows: typeof worktrees) => rows.map(getWorktreeHostIdentity)
  const { result } = renderHook(() =>
    useWorkspaceKanbanWorktreeActions({
      boardDragGroups: [
        { key: 'todo', worktreeIds: keys([a, b]) },
        { key: 'in-progress', worktreeIds: keys([x]) }
      ],
      laneFullWorktreeIds: new Map([['todo', keys([a, b])]]),
      laneViews: new Map([['todo', { items: [a, b] }]]),
      maybeSyncTaskStatuses: vi.fn(),
      sortBy: 'manual',
      updateWorktreeMeta: state.updateWorktreeMeta,
      updateWorktreesMeta: state.updateWorktreesMeta,
      workspaceStatuses: state.workspaceStatuses,
      worktreeById: new Map(worktrees.map((row) => [row.id, row])),
      worktreeByKey: new Map(worktrees.map((row) => [getWorktreeHostIdentity(row), row])),
      manualOrderCatalog: buildWorktreeManualOrderCatalog({ worktrees, folderWorkspaces }),
      worktreesByStatus: new Map([['todo', [a, b]]])
    })
  )
  act(() =>
    result.current.dropPointerDraggedWorktreesInStatus({
      worktreeKeys: keys([x]),
      status: 'todo',
      dropIndex: 1
    })
  )

  const storedRank = (hostId: string) =>
    useAppStore.getState().folderWorkspaces.find((copy) => copy.executionHostId === hostId)
      ?.manualOrder
  await waitFor(() => {
    expect(storedRank('local')).not.toBe(0.5)
    expect(storedRank(REMOTE)).not.toBe(0.25)
  })
  expect(saved.local).toHaveBeenCalledTimes(1)
  expect(saved.remote).toHaveBeenCalledTimes(1)
  expect(callRuntimeRpc.mock.calls[0]?.[0]).toMatchObject({ environmentId: 'env-1' })
  expect(saved.local.mock.calls[0]?.[0].updates).toEqual({ manualOrder: storedRank('local') })
  expect(saved.remote.mock.calls[0]?.[0]).toEqual({ manualOrder: storedRank(REMOTE) })
  // The local copy led the remote one, and still does.
  expect(storedRank('local')).toBeGreaterThan(storedRank(REMOTE)!)
})
