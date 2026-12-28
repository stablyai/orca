import { describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AppState } from '@/store/types'

vi.mock('./worktree-meta-persist', () => ({ persistWorktreeMeta: vi.fn(async () => {}) }))

describe('updateWorktreesMeta folder workspace host forwarding', () => {
  it('forwards executionHostId to updateFolderWorkspace when provided on a folder update', async () => {
    const store = createTestStore()
    const updateFolderWorkspace = vi.fn<AppState['updateFolderWorkspace']>(async () => true)
    store.setState({
      activeWorktreeId: folderWorkspaceKey('folder-1'),
      activeWorkspaceExecutionHostId: 'local',
      updateFolderWorkspace
    })

    await store.getState().updateWorktreesMeta([
      {
        worktreeId: folderWorkspaceKey('folder-1'),
        updates: { workspaceStatus: 'completed' },
        executionHostId: 'ssh:build'
      }
    ])

    expect(updateFolderWorkspace).toHaveBeenCalledWith(
      'folder-1',
      { workspaceStatus: 'completed' },
      { executionHostId: 'ssh:build' }
    )
  })

  it('omits executionHostId options when the caller supplies no host', async () => {
    const store = createTestStore()
    const updateFolderWorkspace = vi.fn<AppState['updateFolderWorkspace']>(async () => true)
    store.setState({ updateFolderWorkspace })

    await store.getState().updateWorktreesMeta([
      {
        worktreeId: folderWorkspaceKey('folder-1'),
        updates: { workspaceStatus: 'completed' }
      }
    ])

    expect(updateFolderWorkspace).toHaveBeenCalledWith('folder-1', {
      workspaceStatus: 'completed'
    })
  })
})
