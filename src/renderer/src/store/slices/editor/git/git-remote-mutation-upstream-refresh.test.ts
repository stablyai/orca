import { describe, expect, it, vi } from 'vitest'
import type {
  GitStatusResult,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
import { refreshGitStatusForWorktree } from '@/components/right-sidebar/source-control/sync/git-status-refresh'
import { SyncRequiresReviewError } from '@/lib/source-control/remote/source-control-remote-error'
import { createEditorStore, flushAsyncRemoteRefresh } from '../editor-slice-test-harness'

const getStatus = vi.fn()
const getUpstream = vi.fn()
const push = vi.fn()
const pull = vi.fn()
vi.mock('@/runtime/source-control/git/runtime-git-status-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRuntimeGitStatus: (...args: unknown[]) => getStatus(...args)
}))
vi.mock('@/runtime/source-control/git/runtime-git-sync-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRuntimeGitUpstreamStatus: (...args: unknown[]) => getUpstream(...args),
  fetchRuntimeGit: async () => {},
  pullRuntimeGit: (...args: unknown[]) => pull(...args),
  pushRuntimeGit: (...args: unknown[]) => push(...args)
}))

const target = { kind: 'local' } as const

function upstream(ahead: number): GitUpstreamStatus {
  return { hasUpstream: true, upstreamName: 'origin/x', ahead, behind: 0 }
}

function statusWithAhead(ahead: number): GitStatusResult {
  return {
    head: 'h',
    branch: 'x',
    entries: [{ path: 'a.ts', status: 'modified', area: 'unstaged' }],
    conflictOperation: 'unknown',
    upstreamStatus: upstream(ahead)
  }
}

describe('upstream refresh after a remote mutation', () => {
  it('keeps the post-push ahead count when a poll that started before the push lands last', async () => {
    const store = createEditorStore()
    let finishStatus: (status: GitStatusResult) => void = () => {}
    getStatus.mockReturnValueOnce(new Promise((resolve) => (finishStatus = resolve)))
    const setGitStatus = vi.fn()
    const poll = refreshGitStatusForWorktree({
      target,
      ownerHostId: null,
      worktreeId: 'wt-1',
      worktreePath: '/repo',
      deps: {
        setGitStatus,
        updateWorktreeGitIdentity: vi.fn(),
        setUpstreamStatus: store.getState().setUpstreamStatus,
        fetchUpstreamStatus: store.getState().fetchUpstreamStatus
      }
    })
    push.mockResolvedValue(undefined)
    getUpstream.mockResolvedValue(upstream(0))

    await store
      .getState()
      .pushBranch('wt-1', '/repo', false, undefined, undefined, { runtimeTarget: target })
    await flushAsyncRemoteRefresh()
    expect(store.getState().remoteStatusesByWorktree['wt-1']).toEqual(upstream(0))

    finishStatus(statusWithAhead(1))
    await poll

    expect(store.getState().remoteStatusesByWorktree['wt-1']).toEqual(upstream(0))
    // The push moved no files, so the poll's file status still lands.
    expect(setGitStatus).toHaveBeenCalledWith('wt-1', statusWithAhead(1))
  })

  it('stops ordinary sync when a fetch reveals patch-equivalent diverged histories', async () => {
    const store = createEditorStore()
    const worktreeId = 'wt-diverged'
    store.getState().setUpstreamStatus(worktreeId, { ...upstream(0), behind: 1 })
    const diverged = { ...upstream(1), behind: 1, behindCommitsArePatchEquivalent: true }
    getUpstream.mockResolvedValue(diverged)
    push.mockClear()
    pull.mockClear()

    const sync = store.getState().syncBranch(worktreeId, '/repo', undefined, undefined, {
      runtimeTarget: target
    })
    await expect(sync).rejects.toBeInstanceOf(SyncRequiresReviewError)
    await flushAsyncRemoteRefresh()

    expect(pull).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(store.getState().remoteStatusesByWorktree[worktreeId]).toEqual(diverged)
    expect(store.getState().isRemoteOperationActive).toBe(false)
  })
})
