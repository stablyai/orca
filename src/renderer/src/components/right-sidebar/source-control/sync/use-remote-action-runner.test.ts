// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RebaseFromBaseResult } from '#shared/git/status/git-status-types'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import { getWorktreeOperationStore } from '../panel/worktree-operation-store'
import { useSourceControlRemoteActionRunner } from './use-remote-action-runner'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

afterEach(() => {
  cleanup()
})

describe('useSourceControlRemoteActionRunner', () => {
  it('does not let an older rebase completion replace the newer marker or error', async () => {
    const first = deferred<RebaseFromBaseResult>()
    const second = deferred<RebaseFromBaseResult>()
    const rebaseFromBase = vi
      .fn<Parameters<typeof useSourceControlRemoteActionRunner>[0]['rebaseFromBase']>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    const operationStore = getWorktreeOperationStore('remote-action-race', null, undefined)
    operationStore.setState({
      remoteActionError: null,
      remoteActionSequence: 0,
      orcaRebase: null
    })
    const target: SourceControlOperationTarget = {
      target: { kind: 'local' },
      worktreeId: 'remote-action-race',
      worktreePath: '/repo',
      connectionId: undefined
    }
    const { result } = renderHook(() =>
      useSourceControlRemoteActionRunner({
        activeRepoTarget: { kind: 'local' },
        activeWorktreeId: 'remote-action-race',
        branchName: 'feature',
        displayedUpstream: undefined,
        effectiveBaseRef: 'main',
        fastForwardBranch: vi.fn(),
        fetchBranch: vi.fn(),
        grouped: { staged: [], unstaged: [], untracked: [] },
        head: 'head',
        operationStore,
        pullBranch: vi.fn(),
        pushBranch: vi.fn(),
        rebaseFromBase,
        refreshActiveGitStatusAfterMutation: vi.fn(async () => {}),
        refreshBranchCompareRef: { current: async () => {} },
        refreshGitHistoryRef: { current: async () => {} },
        reviewPushTarget: undefined,
        syncBranch: vi.fn(),
        worktreePath: '/repo'
      })
    )

    let firstRun!: ReturnType<typeof result.current.runRemoteAction>
    act(() => {
      firstRun = result.current.runRemoteAction('rebase', { target })
    })
    await waitFor(() => expect(rebaseFromBase).toHaveBeenCalledTimes(1))

    let secondRun!: ReturnType<typeof result.current.runRemoteAction>
    act(() => {
      secondRun = result.current.runRemoteAction('rebase', { target })
    })
    await waitFor(() => expect(rebaseFromBase).toHaveBeenCalledTimes(2))

    const newerMarker = { branch: 'feature', upstreamOid: 'new', state: 'done' as const }
    const newerError = {
      kind: 'rebase' as const,
      message: 'newer action failed',
      rawError: 'newer action failed',
      branchName: 'feature'
    }
    operationStore.setState({ orcaRebase: newerMarker, remoteActionError: newerError })

    await act(async () => {
      first.resolve({ integratedUpstreamOid: 'old', headOid: 'old-head' })
      await expect(firstRun).resolves.toEqual({ status: 'superseded' })
    })
    expect(operationStore.getState().orcaRebase).toEqual(newerMarker)
    expect(operationStore.getState().remoteActionError).toEqual(newerError)

    await act(async () => {
      second.resolve({ integratedUpstreamOid: 'new', headOid: 'new-head' })
      await expect(secondRun).resolves.toEqual({ status: 'ok' })
    })
    expect(operationStore.getState().orcaRebase).toEqual({
      branch: 'feature',
      upstreamOid: 'new',
      state: 'done',
      headOid: 'new-head'
    })
  })
})
