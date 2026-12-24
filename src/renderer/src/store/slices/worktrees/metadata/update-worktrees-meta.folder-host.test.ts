import { expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'

vi.mock('./worktree-meta-persist', () => ({ persistWorktreeMeta: vi.fn(async () => {}) }))

// A dense reindex ranks same-id folder copies on different hosts; each write must name its own host.
it('persists each folder workspace rank against the host of the row that was ranked', async () => {
  const store = createTestStore()
  const updateFolderWorkspace = vi.fn(async () => true)
  store.setState({ updateFolderWorkspace } as never)

  await store.getState().updateWorktreesMeta([
    { worktreeId: 'folder:shared', updates: { manualOrder: 1 }, executionHostId: 'local' },
    { worktreeId: 'folder:shared', updates: { manualOrder: 2 }, executionHostId: 'ssh:box' }
  ])

  expect(updateFolderWorkspace).toHaveBeenCalledWith(
    'shared',
    expect.objectContaining({ manualOrder: 1 }),
    { executionHostId: 'local' }
  )
  expect(updateFolderWorkspace).toHaveBeenCalledWith(
    'shared',
    expect.objectContaining({ manualOrder: 2 }),
    { executionHostId: 'ssh:box' }
  )
})
