import type * as ChildProcessModule from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from './gh-exec-file'
import { glabExecFileAsync } from './glab-exec-file'
import { wslAwareSpawn } from '../host-routing/wsl-aware-spawn'

const mocks = vi.hoisted(() => ({
  resolveCommand: vi.fn(),
  execFileCaptureToTermination: vi.fn(),
  spawn: vi.fn()
}))

vi.mock('../host-routing/wsl-command-resolution', () => ({
  resolveCommand: mocks.resolveCommand,
  resolveCommandAsync: async (...args: unknown[]) => mocks.resolveCommand(...args),
  withWslPreparation: vi.fn((cmd) => cmd)
}))

vi.mock('../process-capture/exec-file-capture', () => ({
  execFileCaptureToTermination: mocks.execFileCaptureToTermination
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return { ...actual, spawn: mocks.spawn }
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('resolveCommand env forwarding', () => {
  it('forwards options.env in ghExecFileAsync, glabExecFileAsync, and wslAwareSpawn', async () => {
    const customEnv: NodeJS.ProcessEnv = { PATH: 'C:\\custom-bin', SystemRoot: 'C:\\Windows' }
    mocks.resolveCommand.mockImplementation((command: string, args: string[], cwd?: string) => ({
      binary: `C:\\custom-bin\\${command}.exe`,
      command,
      args,
      cwd,
      wsl: null,
      wslMode: null
    }))
    mocks.execFileCaptureToTermination.mockResolvedValue({ stdout: 'ok', stderr: '' })
    mocks.spawn.mockReturnValue({ pid: 123 })

    await ghExecFileAsync(['--version'], { cwd: 'C:\\repo', env: customEnv })
    expect(mocks.resolveCommand).toHaveBeenCalledWith(
      'gh',
      ['--version'],
      'C:\\repo',
      undefined,
      expect.objectContaining({ env: customEnv })
    )

    mocks.resolveCommand.mockClear()
    await glabExecFileAsync(['--version'], { cwd: 'C:\\repo', env: customEnv })
    expect(mocks.resolveCommand).toHaveBeenCalledWith(
      'glab',
      ['--version'],
      'C:\\repo',
      undefined,
      expect.objectContaining({ env: expect.objectContaining({ PATH: 'C:\\custom-bin' }) })
    )

    mocks.resolveCommand.mockClear()
    wslAwareSpawn('rg', ['--version'], { cwd: 'C:\\repo', env: customEnv })
    expect(mocks.resolveCommand).toHaveBeenCalledWith(
      'rg',
      ['--version'],
      'C:\\repo',
      undefined,
      expect.objectContaining({ env: customEnv })
    )
  })
})
