import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  gitExecFileAsync: vi.fn(),
  localBranchHasNoUnmergedChanges: vi.fn(),
  listWorktreeGraphSharedStrict: vi.fn(),
  isBranchReservedByWorktreeOperation: vi.fn()
}))

vi.mock('../../command-runner/git-exec-file', () => ({
  gitExecFileAsync: mocks.gitExecFileAsync
}))

vi.mock('../../refs/resolution/local-branch-merge-proof', () => ({
  localBranchHasNoUnmergedChanges: mocks.localBranchHasNoUnmergedChanges
}))

vi.mock('../catalog/worktree-scan-cache', () => ({
  listWorktreeGraphSharedStrict: mocks.listWorktreeGraphSharedStrict
}))

vi.mock('../../../../shared/git/worktrees/git-worktree-admin', () => ({
  isBranchReservedByWorktreeOperation: mocks.isBranchReservedByWorktreeOperation
}))

import { deleteBranchAfterWorktreeRemoval, forceDeleteLocalBranch } from './worktree-branch-removal'

describe('worktree-branch-removal', () => {
  beforeEach(() => {
    mocks.gitExecFileAsync.mockReset()
    mocks.localBranchHasNoUnmergedChanges.mockReset()
    mocks.listWorktreeGraphSharedStrict.mockReset()
    mocks.isBranchReservedByWorktreeOperation.mockReset()
    mocks.isBranchReservedByWorktreeOperation.mockResolvedValue(false)
    mocks.listWorktreeGraphSharedStrict.mockResolvedValue([
      {
        path: '/repo',
        head: 'a'.repeat(40),
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      }
    ])
  })

  it('proves squash-merged branches offline first and skips synchronous remote fetch', async () => {
    mocks.gitExecFileAsync.mockImplementation(async (args: string[]) => {
      if (args[0] === 'branch' && args[1] === '-d') {
        throw new Error('error: The branch is not fully merged.')
      }
      return { stdout: '', stderr: '' }
    })
    mocks.localBranchHasNoUnmergedChanges.mockResolvedValueOnce(true)

    const result = await deleteBranchAfterWorktreeRemoval('/repo', 'feature', 'b'.repeat(40), {})

    expect(result).toEqual({})
    expect(mocks.localBranchHasNoUnmergedChanges).toHaveBeenCalledTimes(1)
    expect(mocks.localBranchHasNoUnmergedChanges).toHaveBeenCalledWith(
      expect.objectContaining({ branchName: 'feature', refreshRemoteTargets: false })
    )
    expect(mocks.listWorktreeGraphSharedStrict).toHaveBeenCalledWith('/repo', {})
  })

  it('falls back to refreshing remote targets when offline proof returns false', async () => {
    mocks.gitExecFileAsync.mockImplementation(async (args: string[]) => {
      if (args[0] === 'branch' && args[1] === '-d') {
        throw new Error('error: The branch is not fully merged.')
      }
      return { stdout: '', stderr: '' }
    })
    mocks.localBranchHasNoUnmergedChanges.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    const result = await deleteBranchAfterWorktreeRemoval('/repo', 'feature', 'b'.repeat(40), {})

    expect(result).toEqual({})
    expect(mocks.localBranchHasNoUnmergedChanges).toHaveBeenCalledTimes(2)
    expect(mocks.localBranchHasNoUnmergedChanges).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ refreshRemoteTargets: false })
    )
    expect(mocks.localBranchHasNoUnmergedChanges).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ refreshRemoteTargets: true })
    )
  })

  it('uses coalesced listWorktreeGraphSharedStrict when forceDeleteLocalBranch omits runGit', async () => {
    mocks.gitExecFileAsync.mockResolvedValue({ stdout: '', stderr: '' })

    await forceDeleteLocalBranch('/repo', 'feature', 'b'.repeat(40), undefined, {
      wslDistro: 'Ubuntu'
    })

    expect(mocks.listWorktreeGraphSharedStrict).toHaveBeenCalledWith('/repo', {
      wslDistro: 'Ubuntu'
    })
    expect(
      mocks.gitExecFileAsync.mock.calls.some(
        ([args]) => Array.isArray(args) && args[0] === 'worktree' && args[1] === 'list'
      )
    ).toBe(false)
  })
})
