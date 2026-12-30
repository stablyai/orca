import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  getBranchLineTotalMergeBase,
  registerBranchLineTotalStatusSignal,
  requestBranchLineTotalStatus,
  setBranchLineTotalMergeBase
} from './branch-line-total-request-gate'
import { refreshGitStatusForWorktree } from './git-status-refresh'

const getRuntimeGitStatusMock = vi.fn()

vi.mock('./wsl-status-refusals', () => ({
  getRuntimeGitStatusNotingWslRefusal: (...args: unknown[]) => getRuntimeGitStatusMock(...args)
}))
vi.mock('./settle-worktree-notices', () => ({
  settleCommitNotice: vi.fn(),
  settleRemoteActionNotice: vi.fn()
}))
vi.mock('@/runtime/source-control/git/runtime-git-sync-client', () => ({
  getRuntimeGitUpstreamStatus: vi.fn()
}))

const M1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const M2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

afterEach(() => {
  getRuntimeGitStatusMock.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function markStatus(worktreeId: string): void {
  useAppStore.setState({
    gitStatusByWorktree: {
      ...useAppStore.getState().gitStatusByWorktree,
      [worktreeId]: []
    }
  })
}

function makeDeps() {
  return {
    setGitStatus: vi.fn(),
    updateWorktreeGitIdentity: vi.fn(),
    setUpstreamStatus: vi.fn(),
    fetchUpstreamStatus: vi.fn(async () => null)
  }
}

describe('branch-line-total-request-gate', () => {
  it('retries on reopen when an in-flight merge-base status aborts before applying', async () => {
    const worktreeId = 'wt-abort-in-flight'
    const signal = vi.fn()
    const stop = registerBranchLineTotalStatusSignal(worktreeId, signal)
    markStatus(worktreeId)
    setBranchLineTotalMergeBase(worktreeId, M1)
    requestBranchLineTotalStatus(worktreeId)
    expect(signal).toHaveBeenCalledTimes(1)

    let rejectInFlight!: (err: Error) => void
    getRuntimeGitStatusMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectInFlight = reject
        })
    )

    const controller = new AbortController()
    const deps = makeDeps()
    const inFlight = refreshGitStatusForWorktree({
      target: { kind: 'local' },
      ownerHostId: 'local',
      worktreeId,
      worktreePath: '/repo',
      deps,
      request: {
        signal: controller.signal,
        shouldApply: () => !controller.signal.aborted
      }
    })

    // Hide the panel while the merge-base status is still in flight.
    controller.abort()
    setBranchLineTotalMergeBase(worktreeId, null)
    rejectInFlight(new DOMException('Aborted', 'AbortError'))
    await expect(inFlight).rejects.toThrow('Aborted')
    expect(deps.setGitStatus).not.toHaveBeenCalled()

    // Reopen: the panel requests M1 again and must get a fresh signal.
    setBranchLineTotalMergeBase(worktreeId, M1)
    requestBranchLineTotalStatus(worktreeId)
    expect(signal).toHaveBeenCalledTimes(2)

    stop()
    setBranchLineTotalMergeBase(worktreeId, null)
  })

  it('retries once an aborted in-flight status finishes even if reopened before settlement', async () => {
    const worktreeId = 'wt-fast-reopen'
    const signal = vi.fn()
    const stop = registerBranchLineTotalStatusSignal(worktreeId, signal)
    markStatus(worktreeId)
    setBranchLineTotalMergeBase(worktreeId, M1)
    requestBranchLineTotalStatus(worktreeId)
    expect(signal).toHaveBeenCalledTimes(1)

    let rejectInFlight!: (err: Error) => void
    getRuntimeGitStatusMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectInFlight = reject
        })
    )

    const controller = new AbortController()
    const deps = makeDeps()
    const inFlight = refreshGitStatusForWorktree({
      target: { kind: 'local' },
      ownerHostId: 'local',
      worktreeId,
      worktreePath: '/repo',
      deps,
      request: {
        signal: controller.signal,
        shouldApply: () => !controller.signal.aborted
      }
    })

    // Hide and reopen before the aborted request settles.
    controller.abort()
    setBranchLineTotalMergeBase(worktreeId, null)
    setBranchLineTotalMergeBase(worktreeId, M1)
    requestBranchLineTotalStatus(worktreeId)
    expect(signal).toHaveBeenCalledTimes(1)

    rejectInFlight(new DOMException('Aborted', 'AbortError'))
    await expect(inFlight).rejects.toThrow('Aborted')
    expect(signal).toHaveBeenCalledTimes(2)

    stop()
    setBranchLineTotalMergeBase(worktreeId, null)
  })

  it('skips when matching total is stored or repo is huge, and stops repeating for an older host', async () => {
    getRuntimeGitStatusMock.mockResolvedValueOnce({
      files: [],
      branch: 'feat',
      head: '1111111111111111111111111111111111111111'
    })

    const presentId = 'wt-present'
    const hugeId = 'wt-huge'
    const oldHostId = 'wt-old-host'
    const presentSignal = vi.fn()
    const hugeSignal = vi.fn()
    const oldHostSignal = vi.fn()

    const stopPresent = registerBranchLineTotalStatusSignal(presentId, presentSignal)
    const stopHuge = registerBranchLineTotalStatusSignal(hugeId, hugeSignal)
    const stopOldHost = registerBranchLineTotalStatusSignal(oldHostId, oldHostSignal)

    markStatus(presentId)
    markStatus(hugeId)
    markStatus(oldHostId)
    useAppStore.setState({
      gitBranchLineTotalByWorktree: {
        [presentId]: { added: 2, removed: 0, mergeBase: M1 }
      },
      gitStatusHugeByWorktree: {
        [hugeId]: { limit: 5000 }
      }
    })

    setBranchLineTotalMergeBase(presentId, M1)
    setBranchLineTotalMergeBase(hugeId, M1)
    requestBranchLineTotalStatus(presentId)
    requestBranchLineTotalStatus(hugeId)
    expect(presentSignal).not.toHaveBeenCalled()
    expect(hugeSignal).not.toHaveBeenCalled()

    // Older host answers without branchLineTotal; reopen and switch back must not re-signal M1.
    setBranchLineTotalMergeBase(oldHostId, M1)
    requestBranchLineTotalStatus(oldHostId)
    expect(oldHostSignal).toHaveBeenCalledTimes(1)

    await refreshGitStatusForWorktree({
      target: { kind: 'local' },
      ownerHostId: 'local',
      worktreeId: oldHostId,
      worktreePath: '/repo',
      deps: makeDeps()
    })
    expect(getRuntimeGitStatusMock).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: oldHostId }),
      expect.objectContaining({ branchLineTotalMergeBase: M1 })
    )

    setBranchLineTotalMergeBase(oldHostId, null)
    setBranchLineTotalMergeBase(oldHostId, M1)
    requestBranchLineTotalStatus(oldHostId)
    expect(oldHostSignal).toHaveBeenCalledTimes(1)

    setBranchLineTotalMergeBase(oldHostId, M2)
    requestBranchLineTotalStatus(oldHostId)
    expect(oldHostSignal).toHaveBeenCalledTimes(2)

    stopPresent()
    stopHuge()
    stopOldHost()
    setBranchLineTotalMergeBase(presentId, null)
    setBranchLineTotalMergeBase(hugeId, null)
    setBranchLineTotalMergeBase(oldHostId, null)
  })

  it('does not auto-retry on a non-abort status error and clears pending state when hidden', async () => {
    const worktreeId = 'wt-ipc-error'
    const signal = vi.fn()
    const stop = registerBranchLineTotalStatusSignal(worktreeId, signal)
    markStatus(worktreeId)
    setBranchLineTotalMergeBase(worktreeId, M1)
    requestBranchLineTotalStatus(worktreeId)
    expect(signal).toHaveBeenCalledTimes(1)

    getRuntimeGitStatusMock.mockRejectedValueOnce(new Error('git failed'))
    await expect(
      refreshGitStatusForWorktree({
        target: { kind: 'local' },
        ownerHostId: 'local',
        worktreeId,
        worktreePath: '/repo',
        deps: makeDeps()
      })
    ).rejects.toThrow('git failed')
    expect(signal).toHaveBeenCalledTimes(1)

    // Unrelated status updates for another worktree must not re-signal the same merge base.
    markStatus('wt-other')
    requestBranchLineTotalStatus(worktreeId)
    expect(signal).toHaveBeenCalledTimes(1)

    stop()
    setBranchLineTotalMergeBase(worktreeId, null)
    expect(getBranchLineTotalMergeBase(worktreeId)).toBeUndefined()
  })
})
