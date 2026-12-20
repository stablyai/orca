import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearWindowsPathExecutableCache,
  resolveWindowsPathExecutable,
  resolveWindowsPathExecutableAsync,
  resolveWindowsPathExecutableIfPresentAsync,
  type WindowsPathSlowProbeEvent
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

describe('resolveWindowsPathExecutableAsync', () => {
  it('returns warm positive and negative cache hits without re-statting', async () => {
    const existing = new Set(['C:\\Git\\cmd\\git.exe'])
    const isFile = vi.fn(async (p: string) => existing.has(p))
    const env = { PATH: 'C:\\Git\\cmd', SystemRoot: 'C:\\Windows' }
    let now = 1_000

    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\Git\\cmd\\git.exe')
    const afterFirst = isFile.mock.calls.length

    // Warm cache hit stays free: zero extra stat calls.
    now += 2_000
    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\Git\\cmd\\git.exe')
    expect(isFile.mock.calls.length).toBe(afterFirst)

    // After TTL expires, probes again and picks up changes.
    now += 4_000
    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\Git\\cmd\\git.exe')
    expect(isFile.mock.calls.length).toBeGreaterThan(afterFirst)
  })

  it('remembers stalled directories across TTL cycles so a hung share uses at most one probe', async () => {
    const env = { PATH: 'Z:\\HungShare;C:\\Git\\cmd', SystemRoot: 'C:\\Windows' }
    const slowEvents: WindowsPathSlowProbeEvent[] = []
    let now = 10_000
    const hungProbes: string[] = []
    const isFile = vi.fn(async (p: string) => {
      if (p.startsWith('Z:\\HungShare\\')) {
        hungProbes.push(p)
        // Simulates a permanently stuck libuv fs.stat on a hung network share.
        return new Promise<boolean>(() => {})
      }
      return p === 'C:\\Git\\cmd\\git.exe'
    })

    // First lookup times out once on Z:\HungShare\git.com, logs it, and falls through to C:\Git\cmd\git.exe.
    const first = await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
      cache: true,
      now: () => now,
      probeTimeoutMs: 25,
      stalledDirTtlMs: 60_000,
      onSlowProbe: (event) => slowEvents.push(event)
    })
    expect(first).toBe('C:\\Git\\cmd\\git.exe')
    expect(hungProbes).toEqual(['Z:\\HungShare\\git.com'])
    expect(slowEvents).toHaveLength(1)
    expect(slowEvents[0]).toMatchObject({
      program: 'git',
      pathEntryIndex: 0,
      extension: '.com',
      timedOut: true
    })

    // Expire the 5 s positive cache 6 times (beyond a 4-thread libuv pool) and even past stalledDirTtlMs:
    // the stuck probe never settled, so Z:\HungShare must never receive a second stat or wait again.
    for (let cycle = 1; cycle <= 6; cycle += 1) {
      now += 15_000
      const started = Date.now()
      const resolved = await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 50,
        stalledDirTtlMs: 60_000,
        onSlowProbe: (event) => slowEvents.push(event)
      })
      expect(resolved).toBe('C:\\Git\\cmd\\git.exe')
      expect(Date.now() - started).toBeLessThan(40)
    }
    expect(hungProbes).toEqual(['Z:\\HungShare\\git.com'])
  })

  it('re-probes a previously stalled directory once its stuck probe settles and cooldown expires', async () => {
    const env = { PATH: 'C:\\SlowDir;C:\\Fallback', SystemRoot: 'C:\\Windows' }
    let now = 1_000
    let releaseHungProbe: ((value: boolean) => void) | undefined
    const existing = new Set(['C:\\Fallback\\git.exe'])
    const isFile = vi.fn(async (p: string) => {
      if (p === 'C:\\SlowDir\\git.com' && !releaseHungProbe) {
        return new Promise<boolean>((resolve) => {
          releaseHungProbe = resolve
        })
      }
      return existing.has(p)
    })

    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 25,
        stalledDirTtlMs: 30_000,
        onSlowProbe: () => {}
      })
    ).toBe('C:\\Fallback\\git.exe')

    // Even if the hung probe finishes and C:\SlowDir\git.exe appears, cooldown skips C:\SlowDir.
    releaseHungProbe?.(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    existing.add('C:\\SlowDir\\git.exe')
    now += 6_000
    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 25,
        stalledDirTtlMs: 30_000,
        onSlowProbe: () => {}
      })
    ).toBe('C:\\Fallback\\git.exe')

    // Once both the cache TTL and stalled-directory cooldown expire, C:\SlowDir wins again.
    now += 30_000
    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 25,
        stalledDirTtlMs: 30_000,
        onSlowProbe: () => {}
      })
    ).toBe('C:\\SlowDir\\git.exe')
  })

  it('serializes concurrent probes per directory so a stalled directory blocks a second program from stacking stats', async () => {
    const env = { PATH: 'Z:\\HungShare;C:\\Tools', SystemRoot: 'C:\\Windows' }
    const started: string[] = []
    const isFile = vi.fn(async (p: string) => {
      started.push(p)
      if (p.startsWith('Z:\\HungShare\\')) {
        return new Promise<boolean>(() => {})
      }
      return p === 'C:\\Tools\\git.exe' || p === 'C:\\Tools\\ssh.exe'
    })

    const [gitBin, sshBin] = await Promise.all([
      resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        probeTimeoutMs: 25,
        onSlowProbe: () => {}
      }),
      resolveWindowsPathExecutableAsync('ssh', env, 'win32', isFile, {
        cache: true,
        probeTimeoutMs: 25,
        onSlowProbe: () => {}
      })
    ])

    expect(gitBin).toBe('C:\\Tools\\git.exe')
    expect(sshBin).toBe('C:\\Tools\\ssh.exe')
    // Only one probe should ever enter Z:\HungShare across both concurrent resolutions.
    expect(started.filter((p) => p.startsWith('Z:\\HungShare\\'))).toHaveLength(1)
  })

  it('dedupes concurrent lookups for the same key and isolates caller AbortSignal', async () => {
    const env = { PATH: 'C:\\Git\\cmd', SystemRoot: 'C:\\Windows' }
    let release!: (value: boolean) => void
    const isFile = vi.fn((p: string) =>
      p === 'C:\\Git\\cmd\\git.com'
        ? new Promise<boolean>((resolve) => {
            release = resolve
          })
        : Promise.resolve(p === 'C:\\Git\\cmd\\git.exe')
    )

    const controller = new AbortController()
    const aborted = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
      cache: true,
      signal: controller.signal
    })
    const kept = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, { cache: true })

    controller.abort()
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })

    release(false)
    await expect(kept).resolves.toBe('C:\\Git\\cmd\\git.exe')
    expect(isFile.mock.calls.filter(([p]) => p === 'C:\\Git\\cmd\\git.com')).toHaveLength(1)
  })

  it('does not negative-cache an all-missing lookup that timed out', async () => {
    const env = { PATH: 'Z:\\HungShare', SystemRoot: 'C:\\Windows' }
    let release!: (value: boolean) => void
    let failFirst = true
    let now = 1_000
    const isFile = vi.fn(async (p: string) => {
      if (failFirst && p === 'Z:\\HungShare\\git.com') {
        failFirst = false
        return new Promise<boolean>((resolve) => {
          release = resolve
        })
      }
      return p === 'Z:\\HungShare\\git.exe'
    })

    expect(
      await resolveWindowsPathExecutableIfPresentAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 25,
        stalledDirTtlMs: 1_000,
        onSlowProbe: () => {}
      })
    ).toBeNull()

    release(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Advance past stalledDirTtlMs (1 s) while still inside negative cache TTL (5 s):
    // must re-probe and find git.exe because the timed-out null result was not negative-cached.
    now += 2_000
    expect(
      await resolveWindowsPathExecutableIfPresentAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 25,
        stalledDirTtlMs: 1_000,
        onSlowProbe: () => {}
      })
    ).toBe('Z:\\HungShare\\git.exe')
  })
})
