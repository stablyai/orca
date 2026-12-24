// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useStore } from 'zustand'
import { useAppStore } from '@/store'
import { resolveRebaseContinueState } from '../panel/base-rebase-state'
import type { ContinueRebaseResult } from '../../../../../../shared/git/status/git-status-types'
import { deferred, flush } from './rebase-hook-test-harness'
import { getWorktreeOperationStore } from '../panel/worktree-operation-store'
import { useSourceControlRebaseContinue } from './use-rebase-continue'

const git = vi.hoisted(() => ({ continueRebase: vi.fn<() => Promise<ContinueRebaseResult>>() }))
vi.mock('@/runtime/source-control/git/runtime-git-rebase-client', () => ({
  continueRuntimeGitRebase: git.continueRebase
}))
vi.mock('./remote-refresh', () => ({ refreshSourceControlAfterRemoteAction: vi.fn() }))

afterEach(() => {
  cleanup()
  git.continueRebase.mockReset()
  useAppStore.setState({ gitStatusHeadByWorktree: {} })
})

function inspected(head: string): ContinueRebaseResult {
  return {
    outcome: 'inspected',
    stop: { head, step: '1', incarnation: `rebase-merge:1:0:${head}` },
    branch: 'feature'
  }
}

it('re-reads the stop when HEAD moves mid-inspect and ignores the superseded reading', async () => {
  const operationStore = getWorktreeOperationStore('wt-continue', 'local', 'instance-1')
  const first = deferred<ContinueRebaseResult>()
  const second = deferred<ContinueRebaseResult>()
  git.continueRebase.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const noop = async () => {}
  const activeRepoTarget = { kind: 'local' as const }
  const props = (statusHead: string) => ({
    activeRepoTarget,
    activeWorktreeId: 'wt-continue',
    conflictOperation: 'rebase' as const,
    operationStore,
    rebaseStopUnread: true,
    refreshActiveGitStatusAfterMutation: noop,
    refreshBranchCompareRef: { current: noop },
    refreshGitHistoryRef: { current: noop },
    statusHead,
    rebaseStop: null,
    inspectFailure: null,
    indexObservation: null,
    worktreePath: '/repo'
  })
  const { rerender } = renderHook(
    (p: ReturnType<typeof props>) => useSourceControlRebaseContinue(p),
    {
      initialProps: props('S1')
    }
  )

  // HEAD moved while the S1 inspection was still in flight: a fresh read starts for S2.
  rerender(props('S2'))

  await act(async () => second.resolve(inspected('S2')))
  await act(async () => first.resolve(inspected('S1')))
  await flush()
  expect(operationStore.getState().rebaseStop?.token.head).toBe('S2')
})

it('rechecks a late empty result against the newer index observation', async () => {
  const operationStore = getWorktreeOperationStore('wt-empty-race', 'local', 'instance-1')
  const token = { head: 'S1', step: '1', incarnation: 'run-1' }
  operationStore.setState({ rebaseStop: { token, branch: 'feature', blocked: null } })
  const pending = deferred<ContinueRebaseResult>()
  git.continueRebase.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
    outcome: 'inspected',
    stop: token,
    branch: 'feature',
    indexObservation: 'index-b',
    hasStagedChanges: true
  })
  const target = { kind: 'local' as const }
  const noop = async () => {}
  const { result, rerender } = renderHook(
    ({ indexObservation }: { indexObservation: string }) => {
      const rebaseStop = useStore(operationStore, (state) => state.rebaseStop)
      const inspectFailure = useStore(operationStore, (state) => state.rebaseStopInspectFailure)
      return useSourceControlRebaseContinue({
        activeRepoTarget: target,
        activeWorktreeId: 'wt-empty-race',
        conflictOperation: 'rebase',
        operationStore,
        rebaseStopUnread: !rebaseStop && !inspectFailure,
        rebaseStop,
        inspectFailure,
        indexObservation,
        refreshActiveGitStatusAfterMutation: noop,
        refreshBranchCompareRef: { current: noop },
        refreshGitHistoryRef: { current: noop },
        statusHead: 'S1',
        worktreePath: '/repo'
      })
    },
    { initialProps: { indexObservation: 'index-a' } }
  )
  let continuation!: Promise<void>
  act(() => {
    continuation = result.current.handleContinueRebase()
  })
  rerender({ indexObservation: 'index-b' })
  await act(async () => {
    pending.resolve({
      outcome: 'empty',
      stop: token,
      branch: 'feature',
      indexObservation: 'index-a'
    })
    await continuation
    await flush()
  })
  await act(flush)
  expect(operationStore.getState().rebaseStop).toMatchObject({
    token,
    blocked: null,
    indexObservation: 'index-b'
  })
})

it('keeps Retry busy until the current inspection settles', async () => {
  const operationStore = getWorktreeOperationStore('wt-retry-race', 'local', 'instance-1')
  operationStore.setState({
    rebaseStop: null,
    rebaseStopInspectFailure: { head: 'S1', message: null }
  })
  const first = deferred<ContinueRebaseResult>()
  const second = deferred<ContinueRebaseResult>()
  git.continueRebase.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const target = { kind: 'local' as const }
  const noop = async () => {}
  const { result, rerender } = renderHook(
    ({ head }: { head: string }) => {
      const rebaseStop = useStore(operationStore, (state) => state.rebaseStop)
      const inspectFailure = useStore(operationStore, (state) => state.rebaseStopInspectFailure)
      return useSourceControlRebaseContinue({
        activeRepoTarget: target,
        activeWorktreeId: 'wt-retry-race',
        conflictOperation: 'rebase',
        operationStore,
        rebaseStopUnread: !rebaseStop && !inspectFailure,
        rebaseStop,
        inspectFailure,
        indexObservation: null,
        refreshActiveGitStatusAfterMutation: noop,
        refreshBranchCompareRef: { current: noop },
        refreshGitHistoryRef: { current: noop },
        statusHead: head,
        worktreePath: '/repo'
      })
    },
    { initialProps: { head: 'S1' } }
  )
  act(() => result.current.handleRetryRebaseInspect())
  expect(result.current.isRetryingRebaseInspect).toBe(true)
  rerender({ head: 'S2' })
  await act(async () => {
    first.resolve(inspected('S1'))
    await flush()
  })
  expect(result.current.isRetryingRebaseInspect).toBe(true)
  await act(async () => {
    second.resolve(inspected('S2'))
    await flush()
  })
  expect(result.current.isRetryingRebaseInspect).toBe(false)
  expect(operationStore.getState().rebaseStop?.token.head).toBe('S2')
})

it('offers Retry for a failed read or an incomplete stop even when HEAD is null', () => {
  expect(resolveRebaseContinueState(null, null, { head: null, message: null })).toBe('unreadable')
  expect(
    resolveRebaseContinueState(
      { token: { head: null, step: '1', incarnation: 'run' }, branch: 'feature', blocked: null },
      'S1'
    )
  ).toBe('unreadable')
  expect(
    resolveRebaseContinueState(
      { token: { head: 'S1', step: '1', incarnation: 'run' }, branch: 'feature', blocked: null },
      'S1'
    )
  ).toBe('ready')
})

function renderInspection(worktreeId: string, refresh = async () => {}) {
  const target = { kind: 'local' as const }
  const noop = async () => {}
  const initialProps = { worktreeId, statusHead: 'S1', refresh }
  function useInspection({ worktreeId, statusHead, refresh }: typeof initialProps) {
    const operationStore = getWorktreeOperationStore(worktreeId, 'local', 'instance-1')
    const rebaseStop = useStore(operationStore, (state) => state.rebaseStop)
    const inspectFailure = useStore(operationStore, (state) => state.rebaseStopInspectFailure)
    const state = resolveRebaseContinueState(rebaseStop, statusHead, inspectFailure)
    return {
      state,
      operationStore,
      ...useSourceControlRebaseContinue({
        activeRepoTarget: target,
        activeWorktreeId: worktreeId,
        conflictOperation: 'rebase',
        operationStore,
        rebaseStopUnread: state === 'unknown',
        rebaseStop,
        inspectFailure,
        indexObservation: null,
        refreshActiveGitStatusAfterMutation: refresh,
        refreshBranchCompareRef: { current: noop },
        refreshGitHistoryRef: { current: noop },
        statusHead,
        worktreePath: '/repo'
      })
    }
  }
  return renderHook(useInspection, { initialProps })
}

it('bounds a mismatched inspection until Retry even if the refresh callback changes', async () => {
  const id = 'wt-stale-status'
  useAppStore.setState({ gitStatusHeadByWorktree: { [id]: 'S1' } })
  const first = deferred<ContinueRebaseResult>()
  const retry = deferred<ContinueRebaseResult>()
  git.continueRebase.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise)
  const refresh = vi.fn(async () => {})
  const { result, rerender } = renderInspection(id, refresh)
  const pendingRefresh = deferred<void>()
  const replacement = vi.fn(() => pendingRefresh.promise)
  rerender({ worktreeId: id, statusHead: 'S1', refresh: replacement })
  await act(async () => first.resolve(inspected('S2')))
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(git.continueRebase).toHaveBeenCalledTimes(1)
  expect(result.current.state).toBe('unreadable')
  expect(result.current.operationStore.getState().rebaseStop).toBeNull()

  act(() => result.current.handleRetryRebaseInspect())
  expect(git.continueRebase).toHaveBeenCalledTimes(2)
  await act(async () => retry.resolve(inspected('S2')))
  expect(replacement).toHaveBeenCalledTimes(1)
  expect(result.current.state).toBe('unknown')

  const original = result.current.operationStore
  git.continueRebase.mockResolvedValueOnce(inspected('S1'))
  rerender({ worktreeId: 'wt-other', statusHead: 'S1', refresh: replacement })
  await act(async () => pendingRefresh.resolve())
  expect(original.getState().rebaseStopInspectFailure).toBeNull()
  expect(result.current.state).toBe('ready')
})

it('waits for the new HEAD without publishing a failure before React catches up', async () => {
  const id = 'wt-catching-up'
  useAppStore.setState({ gitStatusHeadByWorktree: { [id]: 'S1' } })
  const next = deferred<ContinueRebaseResult>()
  git.continueRebase.mockResolvedValueOnce(inspected('S2')).mockReturnValueOnce(next.promise)
  const refresh = vi.fn(async () => {
    useAppStore.setState({ gitStatusHeadByWorktree: { [id]: 'S2' } })
  })
  const { result, rerender } = renderInspection(id, refresh)
  let failed = false
  const unsubscribe = result.current.operationStore.subscribe((state) => {
    failed ||= !!state.rebaseStopInspectFailure
  })
  await flush()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(result.current.state).toBe('unknown')
  rerender({ worktreeId: id, statusHead: 'S2', refresh })
  expect(result.current.state).toBe('unknown')
  await act(async () => next.resolve(inspected('S2')))
  unsubscribe()
  expect(failed).toBe(false)
  expect(result.current.state).toBe('ready')
  expect(git.continueRebase).toHaveBeenCalledTimes(2)
})

it('offers recovery after a fulfilled inspection failure and accepts a complete retry', async () => {
  git.continueRebase
    .mockResolvedValueOnce({ outcome: 'failed', message: 'older host' })
    .mockResolvedValueOnce(inspected('S1'))
  const { result } = renderInspection('wt-inspect-failure')
  await act(flush)
  expect(result.current.state).toBe('unreadable')
  await act(async () => {
    result.current.handleRetryRebaseInspect()
    await flush()
  })
  await act(flush)
  expect(result.current.state).toBe('ready')
})

it('ignores an inspection superseded by staging and unstaging during the read', async () => {
  const operationStore = getWorktreeOperationStore('wt-unstage-race', 'local', 'instance-1')
  const token = { head: 'S1', step: '1', incarnation: 'run-1' }
  operationStore.setState({
    rebaseStop: { token, branch: 'feature', blocked: 'empty', indexObservation: 'index-a' }
  })
  const pending = deferred<ContinueRebaseResult>()
  git.continueRebase.mockReturnValueOnce(pending.promise)
  const target = { kind: 'local' as const }
  const noop = async () => {}
  const { rerender } = renderHook(
    ({ indexObservation }: { indexObservation: string }) => {
      const rebaseStop = useStore(operationStore, (state) => state.rebaseStop)
      const inspectFailure = useStore(operationStore, (state) => state.rebaseStopInspectFailure)
      return useSourceControlRebaseContinue({
        activeRepoTarget: target,
        activeWorktreeId: 'wt-unstage-race',
        conflictOperation: 'rebase',
        operationStore,
        rebaseStopUnread: false,
        rebaseStop,
        inspectFailure,
        indexObservation,
        refreshActiveGitStatusAfterMutation: noop,
        refreshBranchCompareRef: { current: noop },
        refreshGitHistoryRef: { current: noop },
        statusHead: 'S1',
        worktreePath: '/repo'
      })
    },
    { initialProps: { indexObservation: 'index-b' } }
  )
  rerender({ indexObservation: 'index-a' })
  await act(async () => {
    pending.resolve({
      outcome: 'inspected',
      stop: token,
      branch: 'feature',
      indexObservation: 'index-b',
      hasStagedChanges: true
    })
    await flush()
  })
  expect(operationStore.getState().rebaseStop).toMatchObject({
    token,
    blocked: 'empty',
    indexObservation: 'index-a'
  })
})

it('keeps the host reason, not Electron’s IPC wrapper, when the inspection rejects', async () => {
  const operationStore = getWorktreeOperationStore('wt-inspect-ipc', 'local', 'instance-1')
  git.continueRebase.mockRejectedValueOnce(
    new Error("Error invoking remote method 'git:continueRebase': Error: WSL distro is stopped")
  )
  const noop = async () => {}
  renderHook(() =>
    useSourceControlRebaseContinue({
      activeRepoTarget: { kind: 'local' as const },
      activeWorktreeId: 'wt-inspect-ipc',
      conflictOperation: 'rebase',
      operationStore,
      rebaseStopUnread: true,
      rebaseStop: null,
      inspectFailure: null,
      indexObservation: null,
      refreshActiveGitStatusAfterMutation: noop,
      refreshBranchCompareRef: { current: noop },
      refreshGitHistoryRef: { current: noop },
      statusHead: 'S1',
      worktreePath: '/repo'
    })
  )
  await act(flush)
  expect(operationStore.getState().rebaseStopInspectFailure?.message).toBe('WSL distro is stopped')
})
