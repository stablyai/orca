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
    let groups = [
      { id: 'root', parentGroupId: null },
      { id: 'child', parentGroupId: 'root' },
      { id: 'outside', parentGroupId: null }
    ]
    let folders = [
      { id: 'folder-root', projectGroupId: 'root' },
      { id: 'folder-child', projectGroupId: 'child' },
      { id: 'folder-retained', projectGroupId: 'root', projectId: 'project-1' },
      { id: 'folder-outside', projectGroupId: 'outside' }
    ]
    let deleteResult = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteGroup reads only these three RuntimeStore methods.
    const store = {
      getProjectGroups: () => groups,
      getFolderWorkspaces: () => folders,
      deleteProjectGroup: vi.fn((groupId: string) => {
        if (!deleteResult) {
          return false
        }
        const deletedIds = new Set(
          groups
            .filter((group) => group.id === groupId || group.parentGroupId === groupId)
            .map((g) => g.id)
        )
        groups = groups.filter((group) => !deletedIds.has(group.id))
        folders = folders.flatMap((folder) => {
          if (!deletedIds.has(folder.projectGroupId)) {
            return [folder]
          }
          return 'projectId' in folder ? [{ ...folder, projectGroupId: '' }] : []
        })
        return true
      })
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
    await createReceipt('folder-retained', 'root')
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
    expect(await createReceipt('folder-retained', 'root')).toMatchObject({
      folderWorkspace: { id: 'folder-retained' }
    })
    ledger.dispose()
  })

  it('forgets a single folder workspace receipt through deleteFolderWorkspace', async () => {
    const folder = {
      id: 'folder-single',
      projectGroupId: 'group-1',
      folderPath: '/tmp/folder-single',
      name: 'folder-single'
    }
    let folders = [folder]
    const store = {
      getFolderWorkspaces: () => folders,
      getProjectGroups: () => [],
      getBotsIncludingPending: () => [],
      getWorkspaceSessionHostIds: () => [],
      removeFolderWorkspace: vi.fn((id: string) => {
        const before = folders.length
        folders = folders.filter((entry) => entry.id !== id)
        return folders.length !== before
      })
    }
    const ledger = new WorktreeCreateIdempotencyLedger()
    const forgetWorktreeCreate = vi.fn((id: string) => ledger.forgetWorktree(id))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteFolderWorkspace reads only these supplied RuntimeStore methods.
    const runtimeStore = store as unknown as RuntimeStore
    const controller = new RuntimeProjectGroupController({
      getStore: () => runtimeStore,
      resolveRepo: vi.fn(),
      notifyReposChanged: vi.fn(),
      assertNoLiveChildWorker: vi.fn(),
      resolveFolderConnectionId: () => null,
      teardownFolderWorkspacePtys: vi.fn(),
      acquireFileWatcherRemoval: async () => ({ finish: vi.fn(async () => undefined) }),
      cleanupRemovedFolderWorkspaceState: vi.fn(),
      emitWorktreeLifecycle: vi.fn(),
      forgetWorktreeCreate
    })
    const createReceipt = () =>
      ledger.run(
        folderWorkspaceCreateDedupeOptions({
          projectGroupId: folder.projectGroupId,
          name: folder.name,
          clientMutationId: folder.id
        }),
        async () => ({ folderWorkspace: { id: folder.id } }),
        (result) => `folder:${result.folderWorkspace.id}`
      )
    await createReceipt()

    await expect(controller.deleteFolderWorkspace(folder.id)).resolves.toMatchObject({
      deleted: true
    })
    expect(forgetWorktreeCreate).toHaveBeenCalledWith(`folder:${folder.id}`)
    await expect(
      ledger.run(
        folderWorkspaceCreateDedupeOptions({
          projectGroupId: folder.projectGroupId,
          name: folder.name,
          clientMutationId: folder.id,
          clientMutationReplayOnly: true
        }),
        async () => ({ folderWorkspace: { id: 'duplicate' } }),
        (result) => `folder:${result.folderWorkspace.id}`
      )
    ).rejects.toMatchObject({ code: RETRY_NOT_REPLAYABLE_CODE })
    ledger.dispose()
  })
})
