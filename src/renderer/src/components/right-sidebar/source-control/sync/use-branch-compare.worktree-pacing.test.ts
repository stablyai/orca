// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const getRuntimeGitBranchCompare = vi.fn()
vi.mock('@/runtime/source-control/git/runtime-git-diff-client', () => ({
  getRuntimeGitBranchCompare: (...args: unknown[]) => getRuntimeGitBranchCompare(...args)
}))
vi.mock('../panel/worktree-scope', () => ({
  useSourceControlScope: () => null,
  sourceControlConnectionId: () => undefined
}))
vi.mock('./use-branch-compare-refresh-triggers', () => ({
  useBranchCompareRefreshTriggers: () => {}
}))

const { useSourceControlBranchCompare } = await import('./use-branch-compare')

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('api', { preflight: { onWslDistroRunning: () => () => {} } })
  getRuntimeGitBranchCompare.mockResolvedValue({
    summary: { baseRef: 'origin/main', compareRef: 'feature', status: 'ready' },
    entries: []
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  getRuntimeGitBranchCompare.mockReset()
})

function mountPanel(initialWorktreeId: string) {
  return renderHook(
    ({ worktreeId }: { worktreeId: string }) =>
      useSourceControlBranchCompare({
        activeRepoTarget: { kind: 'local' },
        activeWorktreeId: worktreeId,
        worktreePath: `/repo/${worktreeId}`,
        compareBaseRef: 'origin/main',
        reviewCompareBase: null,
        isFolder: false,
        branchName: 'feature',
        isBranchVisible: true,
        activeGitStatusHead: null,
        remoteStatus: undefined
      }),
    { initialProps: { worktreeId: initialWorktreeId } }
  )
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const comparedWorktrees = () =>
  getRuntimeGitBranchCompare.mock.calls.map(([context]) => context.worktreeId)

it("returns to a worktree on its own pacing, not the previous worktree's", async () => {
  const panel = mountPanel('wt-a')
  await advance(25_000)
  panel.rerender({ worktreeId: 'wt-b' })
  await advance(6_000)
  expect(comparedWorktrees()).toEqual(['wt-a', 'wt-b'])

  // wt-a's own window has passed even though wt-b compared 6 s ago.
  panel.rerender({ worktreeId: 'wt-a' })
  await advance(0)

  expect(comparedWorktrees()).toEqual(['wt-a', 'wt-b', 'wt-a'])
})

it("waits out a returning worktree's own pacing window", async () => {
  const panel = mountPanel('wt-c')
  await advance(5_000)
  panel.rerender({ worktreeId: 'wt-d' })
  await advance(5_000)
  panel.rerender({ worktreeId: 'wt-c' })
  await advance(19_000)
  expect(comparedWorktrees()).toEqual(['wt-c', 'wt-d'])

  await advance(2_000)

  expect(comparedWorktrees()).toEqual(['wt-c', 'wt-d', 'wt-c'])
})
