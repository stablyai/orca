import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearWindowsPathExecutableCache,
  resolveWindowsPathExecutable,
  resolveWindowsPathExecutableAsync,
  resolveWindowsPathExecutableDetailedAsync,
  resolveWindowsPathExecutableIfPresentAsync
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

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('resolveWindowsPathExecutableAsync', () => {
  it('skips a stalled earlier PATH dir without blocking the event loop, resolves later entries, and self-heals when the OS probe settles', async () => {
    const firstProbe = deferred<boolean>()
    let firstDirStalled = true
    const probed: string[] = []
    const isFile = vi.fn(async (filePath: string) => {
      probed.push(filePath)
      if (filePath.startsWith('Z:\\Slow\\')) {
        return firstDirStalled ? firstProbe.promise : filePath === 'Z:\\Slow\\git.exe'
      }
      return filePath === 'C:\\Second\\git.exe'
    })
    const env = { PATH: 'Z:\\Slow;C:\\Second', SystemRoot: 'C:\\Windows' }

    let ticks = 0
    const tickTimer = setInterval(() => {
      ticks += 1
    }, 5)
    try {
      const first = await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, {
        cache: true,
        probeTimeoutMs: 30
      })
      expect(first).toEqual({ resolved: 'C:\\Second\\git.exe', timedOut: true })
      expect(ticks).toBeGreaterThan(0)
    } finally {
      clearInterval(tickTimer)
    }

    // While the OS probe on Z:\Slow is still unsettled, subsequent calls skip Z:\Slow immediately.
    probed.length = 0
    const whileStalled = await resolveWindowsPathExecutableDetailedAsync(
      'git',
      env,
      'win32',
      isFile,
      { cache: true, probeTimeoutMs: 30 }
    )
    expect(whileStalled).toEqual({ resolved: 'C:\\Second\\git.exe', timedOut: true })
    expect(probed.some((p) => p.startsWith('Z:\\Slow\\'))).toBe(false)

    // Once the unsettled OS probe finishes, Z:\Slow self-heals and takes precedence again.
    firstDirStalled = false
    firstProbe.resolve(false)
    await new Promise((resolve) => setTimeout(resolve, 0))

    const healed = await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, {
      cache: true,
      probeTimeoutMs: 30
    })
    expect(healed).toEqual({ resolved: 'Z:\\Slow\\git.exe', timedOut: false })
  })

  it('caps unsettled stalled directory probes and never negative-caches on timeout', async () => {
    const stalled1 = deferred<boolean>()
    const stalled2 = deferred<boolean>()
    const probed: string[] = []
    let recover = false
    const isFile = vi.fn(async (filePath: string) => {
      probed.push(filePath)
      if (recover) {
        return filePath === 'C:\\Third\\git.exe'
      }
      if (filePath.startsWith('Z:\\Hung1\\')) {
        return stalled1.promise
      }
      if (filePath.startsWith('Y:\\Hung2\\')) {
        return stalled2.promise
      }
      return filePath === 'C:\\Third\\git.exe'
    })
    const env = { PATH: 'Z:\\Hung1;Y:\\Hung2;C:\\Third', SystemRoot: 'C:\\Windows' }

    const timedOutResult = await resolveWindowsPathExecutableIfPresentAsync(
      'git',
      env,
      'win32',
      isFile,
      { cache: true, probeTimeoutMs: 25 }
    )
    // Two stalled dirs hit the unsettled-probe cap, so C:\Third is not probed while both are wedged.
    expect(timedOutResult).toBeNull()
    expect(probed.some((p) => p.startsWith('C:\\Third\\'))).toBe(false)

    // Release stalled probes; timeout must not have populated a negative cache entry.
    recover = true
    stalled1.resolve(false)
    stalled2.resolve(false)
    await new Promise((resolve) => setTimeout(resolve, 0))

    const afterRecovery = await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
      cache: true,
      probeTimeoutMs: 25
    })
    expect(afterRecovery).toBe('C:\\Third\\git.exe')
  })

  it('retains warm cached.resolved within TTL when positive revalidation times out', async () => {
    const stalledRevalidate = deferred<boolean>()
    let stallRevalidation = false
    const isFile = vi.fn(async (filePath: string) => {
      if (filePath === 'C:\\Git\\cmd\\git.exe') {
        return stallRevalidation ? stalledRevalidate.promise : true
      }
      return false
    })
    const env = { PATH: 'C:\\Git\\cmd', SystemRoot: 'C:\\Windows' }
    let now = 5_000

    expect(
      await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 25
      })
    ).toEqual({ resolved: 'C:\\Git\\cmd\\git.exe', timedOut: false })

    stallRevalidation = true
    now += 1_000
    expect(
      await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 25
      })
    ).toEqual({ resolved: 'C:\\Git\\cmd\\git.exe', timedOut: true })

    stalledRevalidate.resolve(true)
  })

  it('deduplicates concurrent in-flight async lookups and repeated normalized PATH entries', async () => {
    const gate = deferred<boolean>()
    const isFile = vi.fn(async (filePath: string) => {
      if (filePath === 'C:\\Tools\\git.com') {
        return gate.promise
      }
      return filePath === 'C:\\Tools\\git.exe'
    })
    const env = {
      PATH: 'C:\\Tools;c:\\tools\\;"C:\\Tools";C:\\Second',
      SystemRoot: 'C:\\Windows'
    }

    const first = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, { cache: true })
    const second = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, { cache: true })
    gate.resolve(false)

    expect(await Promise.all([first, second])).toEqual(['C:\\Tools\\git.exe', 'C:\\Tools\\git.exe'])
    // Only one scan ran (coalesced) and C:\Tools was probed once despite 3 duplicate PATH entries.
    expect(isFile.mock.calls.map(([p]) => p)).toEqual(['C:\\Tools\\git.com', 'C:\\Tools\\git.exe'])
  })

  it('guards against stale async cache writes after clearWindowsPathExecutableCache or a newer sync write', async () => {
    const env = { PATH: 'C:\\First;C:\\Second', SystemRoot: 'C:\\Windows' }
    let now = 20_000

    // Case 1: clearWindowsPathExecutableCache() runs while an async lookup is in flight.
    const slowClearGate = deferred<boolean>()
    const asyncSlow = resolveWindowsPathExecutableAsync(
      'git',
      env,
      'win32',
      async (p) =>
        p === 'C:\\First\\git.com' ? slowClearGate.promise : p === 'C:\\Second\\git.exe',
      { cache: true, now: () => now }
    )
    clearWindowsPathExecutableCache()
    slowClearGate.resolve(false)
    expect(await asyncSlow).toBe('C:\\Second\\git.exe')

    // Cache must still be empty because the stale async completion was discarded.
    const probeAfterClear = vi.fn((p: string) => p === 'C:\\First\\git.exe')
    expect(
      resolveWindowsPathExecutable('git', env, 'win32', probeAfterClear, {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\First\\git.exe')
    expect(probeAfterClear).toHaveBeenCalled()

    // Case 2: a newer sync write completes before an older in-flight async lookup settles.
    clearWindowsPathExecutableCache()
    const slowSyncRaceGate = deferred<boolean>()
    const staleAsync = resolveWindowsPathExecutableAsync(
      'git',
      env,
      'win32',
      async (p) =>
        p === 'C:\\First\\git.com' ? slowSyncRaceGate.promise : p === 'C:\\Second\\git.exe',
      { cache: true, now: () => now }
    )
    // Sync resolves newer C:\First\git.exe and writes to cache while staleAsync is still waiting.
    expect(
      resolveWindowsPathExecutable('git', env, 'win32', (p) => p === 'C:\\First\\git.exe', {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\First\\git.exe')

    slowSyncRaceGate.resolve(false)
    expect(await staleAsync).toBe('C:\\Second\\git.exe')

    // Subsequent lookup must still see the newer sync write (C:\First\git.exe), not C:\Second\git.exe.
    now += 1_000
    expect(
      resolveWindowsPathExecutable('git', env, 'win32', (p) => p === 'C:\\First\\git.exe', {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\First\\git.exe')
  })
})
