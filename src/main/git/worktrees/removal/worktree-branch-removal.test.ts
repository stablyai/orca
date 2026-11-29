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

  it('requires refreshing remote targets before deleting branches not proved by local refs', async () => {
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
      expect.objectContaining({ branchName: 'feature', refreshRemoteTargets: true })
    )
    expect(mocks.listWorktreeGraphSharedStrict).toHaveBeenCalledWith('/repo', {})
  })

  it('uses coalesced listWorktreeGraphSharedStrict pre-delete and fresh read post-delete when runGit is omitted', async () => {
    mocks.gitExecFileAsync.mockResolvedValue({ stdout: '', stderr: '' })

    await forceDeleteLocalBranch('/repo', 'feature', 'b'.repeat(40), undefined, {
      wslDistro: 'Ubuntu'
    })

    expect(mocks.listWorktreeGraphSharedStrict).toHaveBeenCalledTimes(1)
    expect(mocks.listWorktreeGraphSharedStrict).toHaveBeenCalledWith('/repo', {
      wslDistro: 'Ubuntu'
    })
    expect(
      mocks.gitExecFileAsync.mock.calls.filter(
        ([args]) => Array.isArray(args) && args[0] === 'worktree' && args[1] === 'list'
      )
    ).toHaveLength(1)
  })
})
