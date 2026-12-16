import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
import { createEditorStore, flushAsyncRemoteRefresh } from '../editor-slice-test-harness'

const { toast, pull, fastForward, push, getUpstream } = vi.hoisted(() => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() },
  pull: vi.fn(),
  fastForward: vi.fn(),
  push: vi.fn(),
  getUpstream: vi.fn()
}))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/runtime/source-control/git/runtime-git-sync-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRuntimeGitUpstreamStatus: (...args: unknown[]) => getUpstream(...args),
  fetchRuntimeGit: async () => {},
  pullRuntimeGit: (...args: unknown[]) => pull(...args),
  fastForwardRuntimeGit: (...args: unknown[]) => fastForward(...args),
  pushRuntimeGit: (...args: unknown[]) => push(...args)
}))

const options = { runtimeTarget: { kind: 'local' } } as const
const stashedWarning =
  "Pulled. Your uncommitted changes didn't reapply cleanly; they're saved in the stash."

function upstream(ahead: number, behind: number): GitUpstreamStatus {
  return { hasUpstream: true, upstreamName: 'origin/x', ahead, behind }
}

describe('a pull whose autostashed edits did not reapply', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    push.mockResolvedValue(undefined)
    // Before the pull: one commit each way; after it: the local commit still to push.
    getUpstream.mockResolvedValueOnce(upstream(1, 1)).mockResolvedValue(upstream(1, 0))
  })

  it('warns after Pull that the edits are in the stash', async () => {
    pull.mockResolvedValue({ autostashConflict: true })
    await createEditorStore().getState().pullBranch('wt-1', '/repo', undefined, undefined, options)
    await flushAsyncRemoteRefresh()
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(stashedWarning)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('warns after Fast-Forward and returns the conflict to the caller', async () => {
    fastForward.mockResolvedValue({ autostashConflict: true })
    const result = await createEditorStore()
      .getState()
      .fastForwardBranch('wt-1', '/repo', undefined, undefined, options)
    await flushAsyncRemoteRefresh()
    expect(result).toEqual({ autostashConflict: true })
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(stashedWarning)
  })

  it('warns after Sync and still pushes the committed history', async () => {
    pull.mockResolvedValue({ autostashConflict: true })
    await createEditorStore().getState().syncBranch('wt-1', '/repo', undefined, undefined, options)
    await flushAsyncRemoteRefresh()
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(stashedWarning)
    expect(push).toHaveBeenCalledOnce()
  })

  it('still warns when the Sync push after the pull fails', async () => {
    pull.mockResolvedValue({ autostashConflict: true })
    push.mockRejectedValue(new Error('rejected'))
    await expect(
      createEditorStore().getState().syncBranch('wt-1', '/repo', undefined, undefined, options)
    ).rejects.toThrow()
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(stashedWarning)
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it.each([{ autostashConflict: false }, { ok: true }])(
    'stays quiet and Sync still pushes after a clean pull (%o)',
    async (result) => {
      pull.mockResolvedValue(result)
      const store = createEditorStore()
      await store.getState().pullBranch('wt-1', '/repo', undefined, undefined, options)
      getUpstream.mockResolvedValueOnce(upstream(1, 1))
      await store.getState().syncBranch('wt-1', '/repo', undefined, undefined, options)
      await flushAsyncRemoteRefresh()
      expect(toast.warning).not.toHaveBeenCalled()
      expect(push).toHaveBeenCalledOnce()
    }
  )
})
