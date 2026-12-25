// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { wslDistroStoppedMessage } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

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
const { wslBranchCompareRefusals, wslStatusRefusals } = await import('./wsl-status-refusals')
const { useAppStore } = await import('@/store/index')

const listeners = new Set<(distro: string) => void>()
const PATH = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\repo'

beforeEach(() => {
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: string) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  })
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.unstubAllGlobals()
  listeners.clear()
  wslBranchCompareRefusals.resetForTests()
  wslStatusRefusals.resetForTests()
  getRuntimeGitBranchCompare.mockReset()
})

function mount(worktreeId: string, worktreePath: string, isBranchVisible = true) {
  return renderHook(() =>
    useSourceControlBranchCompare({
      activeRepoTarget: { kind: 'local' },
      activeWorktreeId: worktreeId,
      worktreePath,
      compareBaseRef: 'origin/main',
      reviewCompareBase: null,
      isFolder: false,
      branchName: 'feature',
      isBranchVisible,
      activeGitStatusHead: null,
      remoteStatus: undefined
    })
  )
}

const UBUNTU_PATH = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\repo'
const summaryStatus = (id: string) =>
  useAppStore.getState().gitBranchCompareSummaryByWorktree[id]?.status

it('re-runs only the branch compare that distro refused once it runs', async () => {
  vi.useFakeTimers()
  // Each worktree's distro refuses its own compare while stopped.
  getRuntimeGitBranchCompare.mockImplementation((context: { worktreePath: string }) =>
    Promise.reject(
      new Error(
        wslDistroStoppedMessage(context.worktreePath.includes('Ubuntu') ? 'Ubuntu' : 'orca-qa-f4')
      )
    )
  )
  mount('wt-wsl', PATH)
  mount('wt-ubuntu', UBUNTU_PATH)
  // The on-visible recovery runs each compare once, after its jitter.
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(summaryStatus('wt-wsl')).toBe('error')
  expect(summaryStatus('wt-ubuntu')).toBe('error')
  getRuntimeGitBranchCompare.mockReset()
  getRuntimeGitBranchCompare.mockResolvedValue({
    summary: { baseRef: 'origin/main', compareRef: 'feature', status: 'ready' },
    entries: []
  })

  await act(async () => listeners.forEach((listener) => listener('orca-qa-f4')))
  await act(() => vi.advanceTimersByTimeAsync(0))

  expect(getRuntimeGitBranchCompare).toHaveBeenCalledTimes(1)
  expect(getRuntimeGitBranchCompare.mock.calls[0][0]).toMatchObject({ worktreeId: 'wt-wsl' })
  expect(summaryStatus('wt-wsl')).not.toBe('error')
  expect(summaryStatus('wt-ubuntu')).toBe('error')
  vi.useRealTimers()
})

const stopped = () => Promise.reject(new Error(wslDistroStoppedMessage('orca-qa-f4')))
const ready = {
  summary: { baseRef: 'origin/main', compareRef: 'feature', status: 'ready' },
  entries: []
}
const signal = (distro: string) =>
  act(async () => listeners.forEach((listener) => listener(distro)))

it("keeps a refused compare's recovery when that worktree's status read answers", async () => {
  getRuntimeGitBranchCompare.mockImplementation(stopped)
  const { result } = mount('wt-wsl', PATH)
  await act(() => result.current.refreshBranchCompare())
  // Status can answer first (it recovers on the same signal); that must not clear the compare's wait.
  await wslStatusRefusals.track('wt-wsl', PATH, () => Promise.resolve())
  getRuntimeGitBranchCompare.mockReset()
  getRuntimeGitBranchCompare.mockResolvedValue(ready)

  await signal('orca-qa-f4')
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))

  expect(getRuntimeGitBranchCompare).toHaveBeenCalledTimes(1)
})

it('does not re-run a refused compare while its branch section is hidden', async () => {
  getRuntimeGitBranchCompare.mockImplementation(stopped)
  const { result } = mount('wt-wsl', PATH, false)
  await act(() => result.current.refreshBranchCompare())
  getRuntimeGitBranchCompare.mockReset()

  await signal('orca-qa-f4')
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))

  expect(getRuntimeGitBranchCompare).not.toHaveBeenCalled()
})

it('does not re-run a refused compare while the window is hidden', async () => {
  getRuntimeGitBranchCompare.mockImplementation(stopped)
  const { result } = mount('wt-wsl', PATH)
  await act(() => result.current.refreshBranchCompare())
  getRuntimeGitBranchCompare.mockReset()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')

  await signal('orca-qa-f4')
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  visibility.mockRestore()

  expect(getRuntimeGitBranchCompare).not.toHaveBeenCalled()
})

it("shows a stopped distro's refusal without Electron's IPC wrapper", async () => {
  // QA saw "Error invoking remote method 'git:branchCompare': WslDistroStoppedError: …".
  const refusal = wslDistroStoppedMessage('orca-qa-f4', false)
  getRuntimeGitBranchCompare.mockRejectedValue(
    new Error(`Error invoking remote method 'git:branchCompare': WslDistroStoppedError: ${refusal}`)
  )
  const { result } = mount('wt-unwrapped', PATH)
  await act(() => result.current.refreshBranchCompare())
  expect(
    useAppStore.getState().gitBranchCompareSummaryByWorktree['wt-unwrapped']?.errorMessage
  ).toBe(refusal)
})
