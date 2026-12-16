import { beforeEach, describe, expect, it, vi } from 'vitest'

const { gitExecFileAsync } = vi.hoisted(() => ({ gitExecFileAsync: vi.fn() }))
vi.mock('../../../git/command-runner/git-exec-file', () => ({ gitExecFileAsync }))

const { resolveCreateBranchName } = await import('./runtime-worktree-create-git')

const settings = { branchPrefix: 'none' }
const resolve = (override: string) =>
  resolveCreateBranchName('/repo', override, 'unused', settings, null, {}, { gitPlatform: 'linux' })

function execError(fields: Record<string, unknown>): Error {
  return Object.assign(new Error('git check-ref-format failed'), fields)
}

describe('cleaning a typed branch name only when Git rejects it', () => {
  beforeEach(() => {
    gitExecFileAsync.mockReset()
  })

  it('keeps a valid name whose check timed out instead of cleaning it to another branch', async () => {
    gitExecFileAsync.mockRejectedValueOnce(execError({ killed: true, signal: 'SIGTERM' }))
    gitExecFileAsync.mockResolvedValue({ stdout: '', stderr: '' })
    await expect(resolve('feat/c++')).rejects.toThrow('check-ref-format failed')
    expect(gitExecFileAsync).toHaveBeenCalledOnce()
  })

  it('does not clean when Git could not run', async () => {
    gitExecFileAsync.mockRejectedValueOnce(execError({ code: 'ENOENT' }))
    await expect(resolve('feature/Login page')).rejects.toThrow('check-ref-format failed')
    expect(gitExecFileAsync).toHaveBeenCalledOnce()
  })

  it('cleans a name Git rejected and checks the cleaned name', async () => {
    gitExecFileAsync.mockRejectedValueOnce(execError({ code: 128 }))
    gitExecFileAsync.mockResolvedValue({ stdout: '', stderr: '' })
    await expect(resolve('feature/Login page')).resolves.toBe('feature/Login-page')
    expect(gitExecFileAsync).toHaveBeenLastCalledWith(
      ['check-ref-format', '--branch', 'feature/Login-page'],
      expect.objectContaining({ cwd: '/repo' })
    )
  })
})
