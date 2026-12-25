import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { hostWorktreeTargetForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { Store } from '../../../persistence/loading-store/store'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { RuntimeWorktreeLifecycleEvent } from '../../../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { createSenderScopedRequestCancellations } from '../../renderer-requests/sender-scoped-request-cancellation'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import type { executeWorktreeRemoval } from './execute-worktree-removal'

const mocks = vi.hoisted(() => ({
  executeWorktreeRemoval: vi.fn<typeof executeWorktreeRemoval>()
}))

vi.mock('./execute-worktree-removal', () => ({
  executeWorktreeRemoval: mocks.executeWorktreeRemoval
}))

import { registerWorktreeRemovalHandlers } from './register-worktree-removal-handlers'

function createFolderRepo(): Repo {
  return {
    id: 'repo-1',
    path: '/tmp/proj',
    displayName: 'proj',
    badgeColor: '#000000',
    addedAt: 1,
    kind: 'folder'
  }
}

function createHarness(
  repo: Repo,
  onWorktreeLifecycle: (event: RuntimeWorktreeLifecycleEvent) => void
) {
  const store = new Store({ serializedState: '{}' })
  store.addRepo(repo)
  const runtime = new OrcaRuntimeService()
  const context: WorktreeIpcContext = {
    mainWindow: null,
    store,
    runtime,
    options: { onWorktreeLifecycle },
    detectedWorktreeCancellations: createSenderScopedRequestCancellations(),
    worktreeRemovalsInFlight: new Map()
  }
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  registerWorktreeRemovalHandlers(context, ipc)
  const removeHandler = handlers.get('worktrees:remove')
  if (!removeHandler) {
    throw new Error('Expected worktrees:remove handler to be registered')
  }
  return {
    store,
    invokeRemove: (worktreeId: string) =>
      Reflect.apply(removeHandler, undefined, [undefined, { worktreeId }])
  }
}

describe('registerWorktreeRemovalHandlers folder workspace lifecycle path', () => {
  beforeEach(() => {
    mocks.executeWorktreeRemoval.mockReset()
    mocks.executeWorktreeRemoval.mockImplementation(async (ctx, args, repo) => {
      ctx.store.removeWorktreeMeta(hostWorktreeTargetForRepo(args.worktreeId, repo))
      return {}
    })
  })

  it('emits repo.path instead of the generated instance id path for folder-project removal', async () => {
    const repo = createFolderRepo()
    const worktreeId = 'repo-1::/tmp/proj::workspace:uuid-1'
    const onWorktreeLifecycle = vi.fn<(event: RuntimeWorktreeLifecycleEvent) => void>()
    const { store, invokeRemove } = createHarness(repo, onWorktreeLifecycle)

    store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
      displayName: 'Notes'
    })

    await invokeRemove(worktreeId)

    expect(store.getWorktreeMeta(worktreeId)).toBeUndefined()
    expect(onWorktreeLifecycle).toHaveBeenCalledTimes(1)
    expect(onWorktreeLifecycle).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'removed',
        worktreeId,
        path: '/tmp/proj',
        workspaceKind: 'folder'
      })
    )
    expect(onWorktreeLifecycle.mock.calls[0]?.[0]?.path).not.toBe('/tmp/proj::workspace:uuid-1')
  })

  it('captures taskFolderRoot before metadata purge for folder-project removal', async () => {
    const repo = createFolderRepo()
    const worktreeId = 'repo-1::/tmp/proj::workspace:uuid-1'
    const onWorktreeLifecycle = vi.fn<(event: RuntimeWorktreeLifecycleEvent) => void>()
    const { store, invokeRemove } = createHarness(repo, onWorktreeLifecycle)

    store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
      displayName: 'Task',
      taskFolderRoot: '/tmp/task-root'
    })

    await invokeRemove(worktreeId)

    expect(store.getWorktreeMeta(worktreeId)).toBeUndefined()
    expect(onWorktreeLifecycle).toHaveBeenCalledTimes(1)
    expect(onWorktreeLifecycle).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'removed',
        worktreeId,
        path: '/tmp/task-root',
        workspaceKind: 'folder'
      })
    )
    expect(onWorktreeLifecycle.mock.calls[0]?.[0]?.path).not.toBe('/tmp/proj::workspace:uuid-1')
  })
})
