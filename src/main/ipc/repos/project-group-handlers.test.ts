import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import type { Store } from '../../persistence/loading-store/store'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  WorktreeCreateIdempotencyLedger,
  folderWorkspaceCreateDedupeOptions
} from '../../runtime/workspaces/creation/worktree-create-idempotency'
import { RuntimeProjectGroupController } from '../../runtime/repositories/runtime-project-group-controller'
import { registerProjectGroupHandlers } from './project-group-handlers'

type Handler = Parameters<Parameters<typeof registerProjectGroupHandlers>[3]['handle']>[1]

describe('projectGroups:delete', () => {
  it('routes desktop deletion through the project group controller and notifies once', async () => {
    const send = vi.fn()
    const mainWindow = {
      isDestroyed: () => false,
      webContents: { id: 1, isDestroyed: () => false, send }
    }
    let folders = [{ id: 'folder-1', projectGroupId: 'group-1' }]
    const store = {
      getProjectGroups: () => [{ id: 'group-1', parentGroupId: null }],
      getFolderWorkspaces: () => folders,
      deleteProjectGroup: vi.fn(() => {
        folders = []
        return true
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only these project group methods.
    const runtimeStore = store as unknown as RuntimeStore
    const ledger = new WorktreeCreateIdempotencyLedger()
    const controller = new RuntimeProjectGroupController({
      getStore: () => runtimeStore,
      resolveRepo: vi.fn(),
      notifyReposChanged: () => send('repos:changed'),
      assertNoLiveChildWorker: vi.fn(),
      resolveFolderConnectionId: vi.fn(),
      teardownFolderWorkspacePtys: vi.fn(),
      acquireFileWatcherRemoval: vi.fn(),
      cleanupRemovedFolderWorkspaceState: vi.fn(),
      emitWorktreeLifecycle: vi.fn(),
      forgetWorktreeCreate: (id) => ledger.forgetWorktree(id)
    })
    const deleteGroup = vi.spyOn(controller, 'deleteGroup')
    const handlers = new Map<string, Handler>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test invokes only projectGroups:delete from this minimal Store double.
    const typedStore = store as unknown as Store
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration captures only this project's controller for the invoked handler.
    const runtime = {
      parts: { projects: { projectGroups: controller } }
    } as unknown as Parameters<typeof registerProjectGroupHandlers>[2]

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this minimal window implements every method used by the delete handler's notification.
    registerProjectGroupHandlers(mainWindow as unknown as BrowserWindow, typedStore, runtime, {
      handle: (channel, handler) => handlers.set(channel, handler)
    })
    const handler = handlers.get('projectGroups:delete')
    expect(handler).toBeDefined()
    await ledger.run(
      folderWorkspaceCreateDedupeOptions({
        projectGroupId: 'group-1',
        name: 'folder-1',
        clientMutationId: 'folder-create-1'
      }),
      async () => ({ folderWorkspace: { id: 'folder-1' } }),
      (result) => `folder:${result.folderWorkspace.id}`
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler ignores its Electron event argument.
    expect(await handler!({} as never, { groupId: 'group-1' })).toBe(true)

    expect(deleteGroup).toHaveBeenCalledWith('group-1', { workspacesDeletedFirst: undefined })
    expect(store.deleteProjectGroup).toHaveBeenCalledTimes(1)
    expect(send.mock.calls.filter(([channel]) => channel === 'repos:changed')).toHaveLength(1)
    await expect(
      ledger.run(
        folderWorkspaceCreateDedupeOptions({
          projectGroupId: 'group-1',
          name: 'folder-1',
          clientMutationId: 'folder-create-1',
          clientMutationReplayOnly: true
        }),
        async () => ({ folderWorkspace: { id: 'duplicate' } }),
        (result) => `folder:${result.folderWorkspace.id}`
      )
    ).rejects.toMatchObject({ code: RETRY_NOT_REPLAYABLE_CODE })
    ledger.dispose()
  })
})
