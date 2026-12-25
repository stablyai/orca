import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'

describe('the workspace path a dispatched worker is told', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['native', 'repo::C:\\src\\app', { isWsl: false }, 'C:\\src\\app'],
    ['WSL', 'repo::\\\\wsl.localhost\\Ubuntu\\home\\me\\app', { isWsl: true }, '/home/me/app'],
    ['WSL on a Windows drive', 'repo::C:\\src\\app', { isWsl: true }, '/mnt/c/src/app'],
    ['SSH', 'repo::/srv/app', { connectionId: 'ssh-1' }, '/srv/app']
  ])('is spelled for a %s terminal on Windows', (_host, worktreeId, place, expected) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const runtime = new OrcaRuntimeService(null)
    runtime['recordPtyWorktree']('pty-1', worktreeId, place)
    vi.spyOn(runtime, 'getTerminalPtyIdForHandle').mockReturnValue('pty-1')

    expect(runtime.getTerminalOrchestrationCliTarget('term_worker').worktreePath).toBe(expected)
  })
})
