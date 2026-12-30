import { describe, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import {
  WorktreeCreateIdempotencyLedger,
  folderWorkspaceCreateDedupeOptions
} from '../workspaces/creation/worktree-create-idempotency'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'

describe('RuntimeProjectGroupController.deleteGroup', () => {
  it('forgets folder create receipts in a deleted subtree only after deletion succeeds', async () => {
    const groups = [
      { id: 'root', parentGroupId: null },
      { id: 'child', parentGroupId: 'root' },
      { id: 'outside', parentGroupId: null }
    ]
    const folders = [
      { id: 'folder-root', projectGroupId: 'root' },
      { id: 'folder-child', projectGroupId: 'child' },
      { id: 'folder-outside', projectGroupId: 'outside' }
    ]
    let deleteResult = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteGroup reads only these three RuntimeStore methods.
    const store = {
      getProjectGroups: () => groups,
      getFolderWorkspaces: () => folders,
      deleteProjectGroup: vi.fn(() => deleteResult)
    } as unknown as RuntimeStore
    const ledger = new WorktreeCreateIdempotencyLedger()
    const forgetWorktreeCreate = vi.fn((id: string) => ledger.forgetWorktree(id))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteGroup reads only these supplied dependencies.
    const deps = {
      getStore: () => store,
      resolveRepo: vi.fn(),
      notifyReposChanged: vi.fn(),
      assertNoLiveChildWorker: vi.fn(),
      resolveFolderConnectionId: vi.fn(),
      teardownFolderWorkspacePtys: vi.fn(),
      acquireFileWatcherRemoval: vi.fn(),
      cleanupRemovedFolderWorkspaceState: vi.fn(),
      emitWorktreeLifecycle: vi.fn(),
      forgetWorktreeCreate
    } as unknown as RuntimeProjectGroupDependencies
    const controller = new RuntimeProjectGroupController(deps)
    const createReceipt = (id: string, projectGroupId: string) =>
      ledger.run(
        folderWorkspaceCreateDedupeOptions({ projectGroupId, name: id, clientMutationId: id }),
        async () => ({ folderWorkspace: { id } }),
        (result) => `folder:${result.folderWorkspace.id}`
      )
    await createReceipt('folder-root', 'root')
    await createReceipt('folder-child', 'child')
    await createReceipt('folder-outside', 'outside')

    await controller.deleteGroup('root')
    expect(forgetWorktreeCreate).not.toHaveBeenCalled()
    expect(await createReceipt('folder-root', 'root')).toMatchObject({
      folderWorkspace: { id: 'folder-root' }
    })

    deleteResult = true
    await controller.deleteGroup('root')
    expect(forgetWorktreeCreate.mock.calls).toEqual([
      ['folder:folder-root'],
      ['folder:folder-child']
    ])
    await expect(
      ledger.run(
        folderWorkspaceCreateDedupeOptions({
          projectGroupId: 'root',
          name: 'folder-root',
          clientMutationId: 'folder-root',
          clientMutationReplayOnly: true
        }),
        async () => ({ folderWorkspace: { id: 'duplicate' } }),
        (result) => `folder:${result.folderWorkspace.id}`
      )
    ).rejects.toMatchObject({ code: RETRY_NOT_REPLAYABLE_CODE })
    expect(await createReceipt('folder-outside', 'outside')).toMatchObject({
      folderWorkspace: { id: 'folder-outside' }
    })
    ledger.dispose()
  })
})
