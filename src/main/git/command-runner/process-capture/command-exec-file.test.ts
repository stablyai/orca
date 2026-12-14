import type * as WindowsPathExecutableModule from '@orca/process-host/windows-path-executable'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { commandExecFileAsync } from './command-exec-file'

const mocks = vi.hoisted(() => ({
  resolveCommand: vi.fn(),
  resolveWindowsPathExecutableIfPresent: vi.fn<(...args: unknown[]) => string | null>(() => null),
  execFileCapture: vi.fn(),
  spawnCommandCapture: vi.fn()
}))

vi.mock('../host-routing/wsl-command-resolution', () => ({
  resolveCommand: mocks.resolveCommand
}))

vi.mock('@orca/process-host/windows-path-executable', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowsPathExecutableModule>()
  return {
    ...actual,
    resolveWindowsPathExecutableIfPresent: mocks.resolveWindowsPathExecutableIfPresent
  }
})

vi.mock('./exec-file-capture', () => ({
  execFileCapture: mocks.execFileCapture
}))

vi.mock('./spawn-command-capture', () => ({
  spawnCommandCapture: mocks.spawnCommandCapture
}))

const originalPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.clearAllMocks()
})

describe('commandExecFileAsync', () => {
  it('forwards options.env to resolveCommand and resolves bare .cmd shims via real resolveWindowsCommand on win32', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const customEnv = { path: '.;"C:\\Program Files\\nodejs"', SystemRoot: 'C:\\Windows' }
    mocks.resolveCommand.mockReturnValue({
      binary: 'C:\\Windows\\System32\\npm',
      command: 'npm',
      args: ['--version'],
      cwd: 'C:\\repo',
      wsl: null,
      wslMode: null
    })
    mocks.resolveWindowsPathExecutableIfPresent.mockImplementation((program) =>
      program === 'npm.cmd' ? 'C:\\Program Files\\nodejs\\npm.cmd' : null
    )
    mocks.spawnCommandCapture.mockResolvedValue({ stdout: '10.0.0\n', stderr: '' })

    const result = await commandExecFileAsync('npm', ['--version'], {
      cwd: 'C:\\repo',
      env: customEnv
    })

    expect(result.stdout).toBe('10.0.0\n')
    expect(mocks.resolveCommand).toHaveBeenCalledWith('npm', ['--version'], 'C:\\repo', undefined, {
      env: customEnv
    })
    expect(mocks.resolveWindowsPathExecutableIfPresent).toHaveBeenCalledWith(
      'npm',
      customEnv,
      'win32',
      undefined
    )
    expect(mocks.resolveWindowsPathExecutableIfPresent).toHaveBeenCalledWith(
      'npm.cmd',
      customEnv,
      'win32',
      undefined
    )
    expect(mocks.spawnCommandCapture).toHaveBeenCalledWith(
      'C:\\Program Files\\nodejs\\npm.cmd',
      ['--version'],
      expect.objectContaining({ cwd: 'C:\\repo', env: customEnv })
    )
    expect(mocks.execFileCapture).not.toHaveBeenCalled()
  })

  it('retries ENOENT against a non-bare .cmd shim path resolved from the original bare command', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const customEnv = { PATH: 'C:\\tools', SystemRoot: 'C:\\Windows' }
    mocks.resolveCommand.mockReturnValue({
      binary: 'C:\\Windows\\System32\\mycli',
      command: 'mycli',
      args: ['status'],
      cwd: 'C:\\repo',
      wsl: null,
      wslMode: null
    })
    // The native binary resolves first, so the shim is never probed; it then vanishes before the spawn.
    mocks.resolveWindowsPathExecutableIfPresent.mockImplementation((program) =>
      program === 'mycli' ? 'C:\\tools\\mycli.exe' : 'C:\\tools\\mycli.cmd'
    )
    mocks.execFileCapture.mockRejectedValue(
      Object.assign(new Error('spawn C:\\tools\\mycli.exe ENOENT'), {
        code: 'ENOENT',
        syscall: 'spawn C:\\tools\\mycli.exe'
      })
    )
    mocks.spawnCommandCapture.mockResolvedValue({ stdout: 'ok', stderr: '' })

    const result = await commandExecFileAsync('mycli', ['status'], {
      cwd: 'C:\\repo',
      env: customEnv
    })

    expect(result.stdout).toBe('ok')
    expect(mocks.execFileCapture).toHaveBeenCalledWith(
      'C:\\tools\\mycli.exe',
      ['status'],
      expect.objectContaining({ cwd: 'C:\\repo', env: customEnv })
    )
    expect(mocks.spawnCommandCapture).toHaveBeenCalledWith(
      'C:\\tools\\mycli.cmd',
      ['status'],
      expect.objectContaining({ cwd: 'C:\\repo', env: customEnv })
    )
  })

  it('rethrows the original ENOENT instead of running cmd.exe on a shim that does not exist', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    mocks.resolveCommand.mockReturnValue({
      binary: 'C:\\Windows\\System32\\mycli',
      command: 'mycli',
      args: ['status'],
      cwd: 'C:\\repo',
      wsl: null,
      wslMode: null
    })
    mocks.resolveWindowsPathExecutableIfPresent.mockReturnValue(null)
    const missing = Object.assign(new Error('spawn C:\\Windows\\System32\\mycli ENOENT'), {
      code: 'ENOENT',
      syscall: 'spawn C:\\Windows\\System32\\mycli'
    })
    mocks.execFileCapture.mockRejectedValue(missing)

    await expect(commandExecFileAsync('mycli', ['status'], { cwd: 'C:\\repo' })).rejects.toBe(
      missing
    )
    expect(mocks.execFileCapture).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\mycli',
      ['status'],
      expect.objectContaining({ cwd: 'C:\\repo' })
    )
    expect(mocks.spawnCommandCapture).not.toHaveBeenCalled()
  })
})
