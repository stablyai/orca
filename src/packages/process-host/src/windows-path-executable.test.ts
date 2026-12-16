import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearWindowsPathExecutableCache,
  resolveWindowsPathExecutable
} from './windows-path-executable'

afterEach(() => {
  clearWindowsPathExecutableCache()
})

describe('resolveWindowsPathExecutable', () => {
  it('resolves bare commands from absolute PATH entries, skips relative entries and .bat/.cmd shims', () => {
    const existing = new Set([
      '.\\git.com',
      'C:\\depot_tools\\git.bat',
      'C:\\Program Files\\Git\\cmd\\git.exe'
    ])
    const resolved = resolveWindowsPathExecutable(
      'git',
      {
        PATH: '.;relative\\bin;C:\\depot_tools;C:\\Program Files\\Git\\cmd',
        SystemRoot: 'C:\\Windows'
      },
      'win32',
      (p) => existing.has(p)
    )
    expect(resolved).toBe('C:\\Program Files\\Git\\cmd\\git.exe')
  })

  it('never returns a bare name on win32 when the binary is missing from PATH', () => {
    const resolved = resolveWindowsPathExecutable(
      'gh',
      { PATH: 'C:\\Program Files\\Git\\cmd', SystemRoot: 'C:\\Windows' },
      'win32',
      () => false
    )
    expect(resolved).toBe('C:\\Windows\\System32\\gh')
  })

  it('leaves non-win32 and already-qualified paths unchanged', () => {
    expect(resolveWindowsPathExecutable('git', { PATH: '/usr/bin' }, 'darwin', () => false)).toBe(
      'git'
    )
    expect(
      resolveWindowsPathExecutable('C:\\Tools\\git.exe', { PATH: '' }, 'win32', () => false)
    ).toBe('C:\\Tools\\git.exe')
  })

  it('resolves an explicit bare .cmd/.bat shim by its exact name instead of inventing a System32 path', () => {
    const existing = new Set(['.\\npm.cmd', 'C:\\nodejs\\npm.cmd', 'C:\\nodejs\\npm.cmd.exe'])
    const env = { PATH: '.;C:\\nodejs', SystemRoot: 'C:\\Windows' }
    expect(resolveWindowsPathExecutable('npm.cmd', env, 'win32', (p) => existing.has(p))).toBe(
      'C:\\nodejs\\npm.cmd'
    )
    expect(resolveWindowsPathExecutable('build.bat', env, 'win32', (p) => existing.has(p))).toBe(
      'C:\\Windows\\System32\\build.bat'
    )
  })

  it('caches negative lookups for a bounded TTL to avoid repeated PATH scans, then re-probes', () => {
    const existing = new Set<string>()
    const isFile = vi.fn((p: string) => existing.has(p))
    const env = { PATH: 'C:\\Tools;C:\\Program Files\\Git\\cmd', SystemRoot: 'C:\\Windows' }
    let now = 1_000

    expect(
      resolveWindowsPathExecutable('gh', env, 'win32', isFile, { cache: true, now: () => now })
    ).toBe('C:\\Windows\\System32\\gh')
    const firstProbeCalls = isFile.mock.calls.length
    expect(firstProbeCalls).toBeGreaterThan(0)

    // Within TTL, negative cache avoids re-probing PATH.
    now += 2_000
    expect(
      resolveWindowsPathExecutable('gh', env, 'win32', isFile, { cache: true, now: () => now })
    ).toBe('C:\\Windows\\System32\\gh')
    expect(isFile.mock.calls.length).toBe(firstProbeCalls)

    // After TTL expires, newly installed CLI is discovered.
    existing.add('C:\\Tools\\gh.exe')
    now += 4_000
    expect(
      resolveWindowsPathExecutable('gh', env, 'win32', isFile, { cache: true, now: () => now })
    ).toBe('C:\\Tools\\gh.exe')
  })

  it('revalidates positive cache precedence after TTL and invalidates removed binaries immediately', () => {
    const existing = new Set(['C:\\Second\\git.exe'])
    const isFile = vi.fn((p: string) => existing.has(p))
    const env = { PATH: 'C:\\First;C:\\Second', SystemRoot: 'C:\\Windows' }
    let now = 10_000

    expect(
      resolveWindowsPathExecutable('git', env, 'win32', isFile, { cache: true, now: () => now })
    ).toBe('C:\\Second\\git.exe')

    // A higher-priority binary is added to an earlier PATH directory.
    existing.add('C:\\First\\git.exe')
    now += 2_000
    expect(
      resolveWindowsPathExecutable('git', env, 'win32', isFile, { cache: true, now: () => now })
    ).toBe('C:\\Second\\git.exe')

    // Once TTL expires, earlier PATH directory takes precedence.
    now += 4_000
    expect(
      resolveWindowsPathExecutable('git', env, 'win32', isFile, { cache: true, now: () => now })
    ).toBe('C:\\First\\git.exe')

    // If the cached binary disappears before TTL, it is invalidated immediately.
    existing.delete('C:\\First\\git.exe')
    now += 1_000
    expect(
      resolveWindowsPathExecutable('git', env, 'win32', isFile, { cache: true, now: () => now })
    ).toBe('C:\\Second\\git.exe')
  })
})
