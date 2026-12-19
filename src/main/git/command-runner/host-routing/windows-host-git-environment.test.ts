import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  configureWindowsHostGitEnvironmentReadiness,
  prepareWindowsHostGitEnvironment
} from './windows-host-git-environment'
import type { ResolvedCommand } from './wsl-command-resolution'

const originalPlatform = process.platform
const hostResolved: ResolvedCommand = {
  binary: 'C:\\Program Files\\Git\\cmd\\git.exe',
  command: 'git',
  args: ['status'],
  cwd: 'C:\\repo',
  wsl: null,
  wslMode: null
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  configureWindowsHostGitEnvironmentReadiness(null)
  vi.unstubAllEnvs()
})

describe('prepareWindowsHostGitEnvironment', () => {
  it('returns the exact same env reference on warm win32 calls when PATH already matches', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('Path', 'C:\\Program Files\\Git\\cmd')
    configureWindowsHostGitEnvironmentReadiness(async () => {})
    const callerEnv: NodeJS.ProcessEnv = { Path: 'C:\\Program Files\\Git\\cmd', FOO: '1' }

    const ready = prepareWindowsHostGitEnvironment(hostResolved, callerEnv)
    expect(ready).not.toBeNull()
    expect(await ready).toBe(callerEnv)
  })

  it('returns a refreshed env copy when hydration updates process PATH', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('Path', 'C:\\Windows\\System32')
    configureWindowsHostGitEnvironmentReadiness(async () => {
      process.env.Path = 'C:\\Windows\\System32;C:\\Program Files\\Git\\cmd'
    })
    const callerEnv: NodeJS.ProcessEnv = { Path: 'C:\\Windows\\System32', FOO: '1' }

    const refreshed = await prepareWindowsHostGitEnvironment(hostResolved, callerEnv)
    expect(refreshed).not.toBe(callerEnv)
    expect(refreshed?.Path).toBe('C:\\Windows\\System32;C:\\Program Files\\Git\\cmd')
    expect(refreshed?.FOO).toBe('1')
  })
})
