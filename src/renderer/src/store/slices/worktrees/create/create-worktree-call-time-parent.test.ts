// @vitest-environment happy-dom

import { expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { AppState } from '../../../types'

type CreateArgs = Parameters<AppState['createWorktree']>

it('parents a cold-chunk create to the folder active at call time, not after the chunk loads', async () => {
  const create = vi.fn().mockRejectedValue(new Error('stop after capture'))
  Object.assign(window, { api: { worktrees: { create } } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const store = createTestStore()
  seedStore(store, { activeWorkspaceKey: folderWorkspaceKey('folder-a') })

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
