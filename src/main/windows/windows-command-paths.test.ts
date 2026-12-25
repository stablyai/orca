import { describe, expect, it } from 'vitest'
import { resolveWindowsCommand } from './windows-command-paths'

describe('resolveWindowsCommand', () => {
  const env: NodeJS.ProcessEnv = {
    path: '.;.\\bin;C:\\Git\\usr\\bin;"C:\\Program Files\\nodejs"',
    SystemRoot: 'C:\\Windows'
  }

  it('skips relative PATH entries and extensionless files, and reads a quoted lowercase path', () => {
    const files = new Set([
      '.\\npm.cmd',
      '.\\bin\\npm.exe',
      'C:\\Git\\usr\\bin\\npm',
      'C:\\Program Files\\nodejs\\npm.cmd'
    ])
    expect(resolveWindowsCommand('npm', env, 'win32', (p) => files.has(p))).toBe(
      'C:\\Program Files\\nodejs\\npm.cmd'
    )
  })

  it('prefers a native binary over a shim and leaves an absent command bare for the caller', () => {
    const files = new Set(['C:\\Program Files\\nodejs\\gh.cmd', 'C:\\Git\\usr\\bin\\gh.exe'])
    expect(resolveWindowsCommand('gh', env, 'win32', (p) => files.has(p))).toBe(
      'C:\\Git\\usr\\bin\\gh.exe'
    )
    expect(resolveWindowsCommand('gh', env, 'win32', () => false)).toBe('gh')
  })
})
