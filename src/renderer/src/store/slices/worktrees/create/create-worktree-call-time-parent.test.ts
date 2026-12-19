// @vitest-environment happy-dom

import { expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { makeFolderWorkspace } from '../../../folder-workspaces/folder-workspace.test-fixture'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { AppState } from '../../../types'

type CreateArgs = Parameters<AppState['createWorktree']>

const GROUP: ProjectGroup = {
  id: 'group-a',
  name: 'Folder A',
  parentPath: TEST_REPO.path,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0,
  executionHostId: 'local'
}

it('parents a cold-chunk create to the folder active at call time, not after the chunk loads', async () => {
  const create = vi.fn().mockRejectedValue(new Error('stop after capture'))
  Object.assign(window, { api: { worktrees: { create } } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const store = createTestStore()
  seedStore(store, {
    activeWorkspaceKey: folderWorkspaceKey('folder-a'),
    repos: [{ ...TEST_REPO, executionHostId: 'local' }],
    projectGroups: [GROUP],
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'folder-a',
        projectGroupId: GROUP.id,
        folderPath: TEST_REPO.path,
        executionHostId: 'local'
      })
    ]
  })

  const args: CreateArgs = [TEST_REPO.id, 'feature']
  args[25] = { branchIntent: 'create-exact' }
  const created = store.getState().createWorktree(...args)
  // The user switches workspace while the createWorktree chunk is still loading.
  store.setState({ activeWorkspaceKey: folderWorkspaceKey('folder-b') })

  await expect(created).rejects.toThrow('stop after capture')
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0][0]).toMatchObject({
    parentWorkspace: folderWorkspaceKey('folder-a')
  })
})
