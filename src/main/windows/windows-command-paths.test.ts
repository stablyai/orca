import { describe, expect, it } from 'vitest'
import { resolveWindowsPathExecutableIfPresent } from '@orca/process-host/windows-path-executable'
import { resolveWindowsCommandAsync } from './windows-command-paths'

describe('resolveWindowsCommandAsync', () => {
  const env: NodeJS.ProcessEnv = {
    path: '.;.\\bin;C:\\Git\\usr\\bin;"C:\\Program Files\\nodejs"',
    SystemRoot: 'C:\\Windows'
  }

  it('skips relative PATH entries and extensionless files, and reads a quoted lowercase path', async () => {
    const files = new Set([
      '.\\npm.cmd',
      '.\\bin\\npm.exe',
      'C:\\Git\\usr\\bin\\npm',
      'C:\\Program Files\\nodejs\\npm.cmd'
    ])
    expect(await resolveWindowsCommandAsync('npm', env, 'win32', async (p) => files.has(p))).toBe(
      'C:\\Program Files\\nodejs\\npm.cmd'
    )
    expect(
      resolveWindowsPathExecutableIfPresent('npm.cmd', env, 'win32', (p) => files.has(p))
    ).toBe('C:\\Program Files\\nodejs\\npm.cmd')
  })

  it('prefers a native binary over a shim and leaves an absent command bare for the caller', async () => {
    const files = new Set(['C:\\Program Files\\nodejs\\gh.cmd', 'C:\\Git\\usr\\bin\\gh.exe'])
    expect(await resolveWindowsCommandAsync('gh', env, 'win32', async (p) => files.has(p))).toBe(
      'C:\\Git\\usr\\bin\\gh.exe'
    )
    expect(await resolveWindowsCommandAsync('gh', env, 'win32', async () => false)).toBe('gh')
  })
})
