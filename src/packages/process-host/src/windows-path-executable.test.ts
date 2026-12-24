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

const flushMacrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('resolveWindowsPathExecutableAsync', () => {
  it('skips a stalled earlier PATH dir without blocking the event loop, resolves later entries, and self-heals', async () => {
    const firstProbe = deferred<boolean>()
    let stalled = true
    const probed: string[] = []
    const isFile = vi.fn(async (p: string) => {
      probed.push(p)
      if (p.startsWith('Z:\\Slow\\')) {
        return stalled ? firstProbe.promise : p === 'Z:\\Slow\\git.exe'
      }
      return p === 'C:\\Second\\git.exe'
    })
    const env = { PATH: 'Z:\\Slow;C:\\Second', SystemRoot: 'C:\\Windows' }
    const opts = { cache: true, probeTimeoutMs: 30 }

    let ticks = 0
    const tickTimer = setInterval(() => {
      ticks += 1
    }, 5)
    try {
      expect(
        await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, opts)
      ).toEqual({
        resolved: 'C:\\Second\\git.exe',
        timedOut: true
      })
      expect(ticks).toBeGreaterThan(0)
    } finally {
      clearInterval(tickTimer)
    }

    probed.length = 0
    expect(
      await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, opts)
    ).toEqual({
      resolved: 'C:\\Second\\git.exe',
      timedOut: true
    })
    expect(probed.some((p) => p.startsWith('Z:\\Slow\\'))).toBe(false)

    stalled = false
    firstProbe.resolve(false)
    await flushMacrotask()
    expect(
      await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, opts)
    ).toEqual({
      resolved: 'Z:\\Slow\\git.exe',
      timedOut: false
    })
  })

  it('lets a queued lookup use whichever probe slot opens first', async () => {
    const first = deferred<boolean>()
    const find = (dir: string, isFile: () => Promise<boolean>) =>
      resolveWindowsPathExecutableIfPresentAsync('git.exe', { PATH: dir }, 'win32', isFile)

    // The first probe cannot finish until the third runs in the second probe's slot.
    const paths = await Promise.all([
      find('C:\\First', () => first.promise),
      find('C:\\Second', async () => true),
      find('C:\\Third', async () => {
        first.resolve(true)
        return true
      })
    ])
    expect(paths).toEqual(['C:\\First\\git.exe', 'C:\\Second\\git.exe', 'C:\\Third\\git.exe'])
  })

  it('caps unsettled stalled probes, bounds concurrent distinct-dir probes, and never negative-caches on timeout', async () => {
    const gates: { resolve: (value: boolean) => void }[] = []
    let active = 0
    let peak = 0
    let recover = false
    const isFile = vi.fn(async (p: string) => {
      if (recover) {
        return p === 'D:\\Third\\git.exe'
      }
      if (p.startsWith('C:')) {
        return false
      }
      active += 1
      peak = Math.max(peak, active)
      const gate = deferred<boolean>()
      gates.push(gate)
      const result = await gate.promise
      active -= 1
      return result
    })

    const burst = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        resolveWindowsPathExecutableDetailedAsync(
          'git',
          { PATH: `Z:\\Hung${i};D:\\Third`, SystemRoot: 'C:\\Windows' },
          'win32',
          isFile,
          { cache: true, probeTimeoutMs: 25 }
        )
      )
    )
    expect(burst.every((r) => r.resolved === null && r.timedOut)).toBe(true)
    expect(peak).toBeLessThanOrEqual(2)
    expect(gates).toHaveLength(2)

    // Release stalled probes; timeout must not have populated a negative cache entry.
    recover = true
    for (const gate of gates) {
      gate.resolve(false)
    }
    await flushMacrotask()
    expect(
      await resolveWindowsPathExecutableIfPresentAsync(
        'git',
        { PATH: 'Z:\\Hung0;D:\\Third', SystemRoot: 'C:\\Windows' },
        'win32',
        isFile,
        { cache: true, probeTimeoutMs: 25 }
      )
    ).toBe('D:\\Third\\git.exe')
  })

  it('searches a directory again when its slow probe answers, instead of reporting a present tool absent', async () => {
    const slowProbe = deferred<boolean>()
    const isFile = vi.fn(async (p: string) =>
      p === 'D:\\Slow\\git.com' ? slowProbe.promise : p === 'D:\\Slow\\git.exe'
    )
    const env = { PATH: 'D:\\Slow', SystemRoot: 'C:\\Windows' }
    const opts = { cache: true, probeTimeoutMs: 25 }

    const waiting = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, opts)
    // The lookup that does not wait gives up now, and must not decide the result of the one that does.
    expect(
      await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, opts)
    ).toEqual({ resolved: null, timedOut: true })
    slowProbe.resolve(false)
    expect(await waiting).toBe('D:\\Slow\\git.exe')
    expect(isFile.mock.calls.filter(([p]) => p === 'D:\\Slow\\git.com')).toHaveLength(1)
  })

  it('reaches the system drive past two hung directories without probing a third', async () => {
    const gates: { resolve: (value: boolean) => void }[] = []
    const isFile = async (p: string) => {
      if (!p.startsWith('Z:')) {
        return p === 'C:\\Git\\git.exe'
      }
      const gate = deferred<boolean>()
      gates.push(gate)
      return gate.promise
    }
    const env = { PATH: 'Z:\\A;Z:\\B;Z:\\C;C:\\Git', SystemRoot: 'C:\\Windows' }
    try {
      expect(
        await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, { probeTimeoutMs: 25 })
      ).toBe('C:\\Git\\git.exe')
      expect(gates).toHaveLength(2)
    } finally {
      for (const gate of gates) {
        gate.resolve(false)
      }
      await flushMacrotask()
    }
  })

  it('retains warm cached.resolved within TTL when positive revalidation times out', async () => {
    const stalledRevalidate = deferred<boolean>()
    let stall = false
    const isFile = vi.fn(async (p: string) =>
      p === 'C:\\Git\\cmd\\git.exe' ? (stall ? stalledRevalidate.promise : true) : false
    )
    const env = { PATH: 'C:\\Git\\cmd', SystemRoot: 'C:\\Windows' }
    let now = 5_000
    const opts = { cache: true, now: () => now, probeTimeoutMs: 25 }

    expect(
      await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, opts)
    ).toEqual({
      resolved: 'C:\\Git\\cmd\\git.exe',
      timedOut: false
    })
    stall = true
    now += 1_000
    expect(
      await resolveWindowsPathExecutableDetailedAsync('git', env, 'win32', isFile, opts)
    ).toEqual({
      resolved: 'C:\\Git\\cmd\\git.exe',
      timedOut: true
    })
    stalledRevalidate.resolve(true)
  })

  it('deduplicates concurrent in-flight async lookups and repeated normalized PATH entries', async () => {
    const gate = deferred<boolean>()
    const isFile = vi.fn(async (p: string) =>
      p === 'C:\\Tools\\git.com' ? gate.promise : p === 'C:\\Tools\\git.exe'
    )
    const env = { PATH: 'C:\\Tools;c:\\tools\\;"C:\\Tools";C:\\Second', SystemRoot: 'C:\\Windows' }

    const first = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, { cache: true })
    const second = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, { cache: true })
    gate.resolve(false)
    expect(await Promise.all([first, second])).toEqual(['C:\\Tools\\git.exe', 'C:\\Tools\\git.exe'])
    expect(isFile.mock.calls.map(([p]) => p)).toEqual(['C:\\Tools\\git.com', 'C:\\Tools\\git.exe'])
  })

  it('guards against stale async cache writes after clear or a newer sync write', async () => {
    const env = { PATH: 'C:\\First;C:\\Second', SystemRoot: 'C:\\Windows' }
    let now = 20_000
    const opts = { cache: true, now: () => now }

    const clearGate = deferred<boolean>()
    const asyncSlow = resolveWindowsPathExecutableAsync(
      'git',
      env,
      'win32',
      async (p) => (p === 'C:\\First\\git.com' ? clearGate.promise : p === 'C:\\Second\\git.exe'),
      opts
    )
    clearWindowsPathExecutableCache()
    clearGate.resolve(false)
    expect(await asyncSlow).toBe('C:\\Second\\git.exe')

    const probeAfterClear = vi.fn((p: string) => p === 'C:\\First\\git.exe')
    expect(resolveWindowsPathExecutable('git', env, 'win32', probeAfterClear, opts)).toBe(
      'C:\\First\\git.exe'
    )
    expect(probeAfterClear).toHaveBeenCalled()

    clearWindowsPathExecutableCache()
    const syncRaceGate = deferred<boolean>()
    const staleAsync = resolveWindowsPathExecutableAsync(
      'git',
      env,
      'win32',
      async (p) =>
        p === 'C:\\First\\git.com' ? syncRaceGate.promise : p === 'C:\\Second\\git.exe',
      opts
    )
    expect(
      resolveWindowsPathExecutable('git', env, 'win32', (p) => p === 'C:\\First\\git.exe', opts)
    ).toBe('C:\\First\\git.exe')
    syncRaceGate.resolve(false)
    expect(await staleAsync).toBe('C:\\Second\\git.exe')

    now += 1_000
    expect(
      resolveWindowsPathExecutable('git', env, 'win32', (p) => p === 'C:\\First\\git.exe', opts)
    ).toBe('C:\\First\\git.exe')
  })
})
