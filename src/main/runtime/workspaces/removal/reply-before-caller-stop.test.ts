import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteFolderWorkspaceRow } from '../../repositories/folder-workspace-deletion'
import type { RuntimeProjectGroupDependencies } from '../../repositories/runtime-project-group-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  CALLER_STOP_GRACE_MS,
  replyBeforeCallerStop,
  type BeforeCallerStop
} from './reply-before-caller-stop'

afterEach(() => {
  vi.useRealTimers()
})

/** A folder workspace whose removal records each step, so tests can read reply/stop order. */
function createFolderRemoval(options: { botHome?: boolean } = {}) {
  const steps: string[] = []
  const rawStore = {
    getFolderWorkspaces: () => [
      { id: 'fw-1', projectGroupId: 'group-1', name: 'Probe', folderPath: '/work/probe' }
    ],
    getProjectGroups: () => [],
    getBots: () => (options.botHome ? [{ id: 'bot-1', folderWorkspaceId: 'fw-1' }] : []),
    getWorkspaceSessionHostIds: () => [],
    removeFolderWorkspace: () => {
      steps.push('forget row')
      return true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the RuntimeStore methods read by deleteFolderWorkspaceRow.
  const store = rawStore as unknown as RuntimeStore
  const deps: RuntimeProjectGroupDependencies = {
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(async () => {
      steps.push('stop terminals')
    }),
    acquireFileWatcherRemoval: vi.fn(async () => {
      steps.push('hold watcher gate')
      return { finish: async () => undefined }
    }),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle: vi.fn(),
    isBotGroupHome: () => false
  }
  const remove = (beforeCallerStop?: BeforeCallerStop) =>
    deleteFolderWorkspaceRow(deps, 'fw-1', beforeCallerStop ? { beforeCallerStop } : {})
  return { steps, remove }
}

describe('replyBeforeCallerStop', () => {
  it('answers once every refusal passed, then stops the caller after the grace and finishes', async () => {
    vi.useFakeTimers()
    const { steps, remove } = createFolderRemoval()
    const onLateFailure = vi.fn()

    const outcome = await replyBeforeCallerStop(remove, { onLateFailure })
    steps.push('reply')

    expect(outcome).toEqual({ kind: 'accepted', fields: {} })
    // The watcher gate can refuse an overlapping delete, so it is held before the caller hears yes.
    expect(steps).toEqual(['hold watcher gate', 'reply'])
    await vi.advanceTimersByTimeAsync(CALLER_STOP_GRACE_MS)
    expect(steps).toEqual(['hold watcher gate', 'reply', 'stop terminals', 'forget row'])
    expect(onLateFailure).not.toHaveBeenCalled()
  })

  it('reports a refusal to the caller, which nothing has stopped', async () => {
    const { steps, remove } = createFolderRemoval({ botHome: true })

    await expect(replyBeforeCallerStop(remove, { onLateFailure: vi.fn() })).rejects.toThrow(
      'Cannot delete a bot home folder workspace directly'
    )
    expect(steps).toEqual([])
  })

  it('carries what the removal already knows into the early reply', async () => {
    const outcome = await replyBeforeCallerStop(
      async (beforeCallerStop) => {
        await beforeCallerStop({
          archiveHookSkipped: { reason: 'skipped' },
          warning: 'hook skipped'
        })
        await beforeCallerStop()
        return { deleted: true }
      },
      { graceMs: 0, onLateFailure: vi.fn() }
    )

    expect(outcome).toEqual({
      kind: 'accepted',
      fields: { archiveHookSkipped: { reason: 'skipped' }, warning: 'hook skipped' }
    })
  })

  it('logs a failure after the reply instead of leaving it unhandled', async () => {
    const failure = new Error('git worktree remove failed')
    const onLateFailure = vi.fn()

    const outcome = await replyBeforeCallerStop(
      async (beforeCallerStop) => {
        await beforeCallerStop()
        throw failure
      },
      { graceMs: 0, onLateFailure }
    )

    expect(outcome).toEqual({ kind: 'accepted', fields: {} })
    await vi.waitFor(() => expect(onLateFailure).toHaveBeenCalledWith(failure))
  })
})
