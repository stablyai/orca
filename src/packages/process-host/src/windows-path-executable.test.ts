import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearWindowsPathExecutableCache,
  resolveWindowsPathExecutable,
  resolveWindowsPathExecutableIfPresentAsync,
  type WindowsPathSlowProbeEvent
} from './windows-path-executable'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.useRealTimers()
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
  it('keeps the event loop ticking while a probe hangs, skips the rest of that directory and reports the timeout without raw paths', async () => {
    vi.useFakeTimers()
    const existing = new Set(['C:\\Program Files\\Git\\cmd\\git.exe'])
    const probed: string[] = []
    const isFileAsync = async (filePath: string) => {
      probed.push(filePath)
      if (filePath === 'C:\\Stalled\\git.com') {
        // Never answers: only the bounded probe timeout can end this lookup.
        return new Promise<boolean>(() => {})
      }
      return existing.has(filePath)
    }
    const events: WindowsPathSlowProbeEvent[] = []
    let ticks = 0
    const heartbeat = setInterval(() => {
      ticks += 1
    }, 10)
    const resolution = resolveWindowsPathExecutableIfPresentAsync(
      'git',
      { PATH: '.;C:\\Stalled;C:\\Program Files\\Git\\cmd', SystemRoot: 'C:\\Windows' },
      'win32',
      isFileAsync,
      { probeTimeoutMs: 40, onSlowProbe: (event) => events.push(event) }
    )
    await vi.advanceTimersByTimeAsync(40)
    expect(ticks).toBeGreaterThan(0)
    const resolved = await resolution
    clearInterval(heartbeat)
    expect(resolved).toBe('C:\\Program Files\\Git\\cmd\\git.exe')
    expect(probed).not.toContain('C:\\Stalled\\git.exe')
    expect(events).toContainEqual(
      expect.objectContaining({
        program: 'git',
        pathEntryIndex: 0,
        extension: '.com',
        timedOut: true
      })
    )
    expect(JSON.stringify(events)).not.toContain('C:\\')
  })

  it('caches a positive hit found after skipping a stalled PATH dir so the next call never re-probes the stalled dir', async () => {
    vi.useFakeTimers()
    const existing = new Set(['C:\\Program Files\\Git\\cmd\\git.exe'])
    const probed: string[] = []
    const isFileAsync = async (filePath: string) => {
      probed.push(filePath)
      if (filePath === 'C:\\Stalled\\git.com') {
        return new Promise<boolean>(() => {})
      }
      return existing.has(filePath)
    }
    const env = { PATH: '.;C:\\Stalled;C:\\Program Files\\Git\\cmd', SystemRoot: 'C:\\Windows' }
    const options = { cache: true, probeTimeoutMs: 40, now: () => 1_000 }
    const first = resolveWindowsPathExecutableIfPresentAsync(
      'git',
      env,
      'win32',
      isFileAsync,
      options
    )
    await vi.advanceTimersByTimeAsync(40)
    expect(await first).toBe('C:\\Program Files\\Git\\cmd\\git.exe')
    const probesBeforeSecond = probed.length
    const second = resolveWindowsPathExecutableIfPresentAsync('git', env, 'win32', isFileAsync, {
      ...options,
      now: () => 2_000
    })
    expect(await second).toBe('C:\\Program Files\\Git\\cmd\\git.exe')
    expect(probed.slice(probesBeforeSecond)).not.toContain('C:\\Stalled\\git.com')
  })

  it('shares one in-flight probe across concurrent callers and rejects only the aborted caller', async () => {
    const existing = new Set(['C:\\Tools\\git.exe'])
    let probes = 0
    const gate = deferred<boolean>()
    const isFileAsync = async (filePath: string) => {
      probes += 1
      if (filePath === 'C:\\Tools\\git.com') {
        return gate.promise
      }
      return existing.has(filePath)
    }
    const env = { PATH: 'C:\\Tools;C:\\Other', SystemRoot: 'C:\\Windows' }
    const controller = new AbortController()
    const first = resolveWindowsPathExecutableIfPresentAsync('git', env, 'win32', isFileAsync, {
      cache: true,
      now: () => 1_000,
      signal: controller.signal
    })
    const second = resolveWindowsPathExecutableIfPresentAsync('git', env, 'win32', isFileAsync, {
      cache: true,
      now: () => 1_000
    })
    controller.abort()
    await expect(first).rejects.toThrow(/abort/i)
    gate.resolve(false)
    expect(await second).toBe('C:\\Tools\\git.exe')
    expect(probes).toBe(2)
  })

  it('returns null without negative-caching when every probe times out, so the next call re-probes', async () => {
    vi.useFakeTimers()
    const existing = new Set<string>()
    const stalled = new Set([
      'C:\\Slow\\git.com',
      'C:\\Slow\\git.exe',
      'C:\\Other\\git.com',
      'C:\\Other\\git.exe'
    ])
    const isFileAsync = async (filePath: string) => {
      if (stalled.has(filePath)) {
        return new Promise<boolean>(() => {})
      }
      return existing.has(filePath)
    }
    const env = { PATH: 'C:\\Slow;C:\\Other', SystemRoot: 'C:\\Windows' }
    const firstPromise = resolveWindowsPathExecutableIfPresentAsync(
      'git',
      env,
      'win32',
      isFileAsync,
      { cache: true, now: () => 1_000, probeTimeoutMs: 40 }
    )
    // Four stalled directories, one bounded timeout each.
    await vi.advanceTimersByTimeAsync(200)
    expect(await firstPromise).toBeNull()
    existing.add('C:\\Windows\\System32\\git.exe')
    const secondPromise = resolveWindowsPathExecutableIfPresentAsync(
      'git',
      env,
      'win32',
      isFileAsync,
      { cache: true, now: () => 1_001, probeTimeoutMs: 40 }
    )
    await vi.advanceTimersByTimeAsync(200)
    expect(await secondPromise).toBe('C:\\Windows\\System32\\git.exe')
  })

  it('emits slow-but-found probe events and revalidates a deleted cached binary against the next PATH entry', async () => {
    vi.useFakeTimers()
    const existing = new Set(['C:\\First\\git.exe', 'C:\\Second\\git.exe'])
    const entered = deferred<void>()
    const release = deferred<void>()
    let gated = false
    const isFileAsync = async (filePath: string) => {
      if (filePath === 'C:\\First\\git.exe' && !gated) {
        gated = true
        entered.resolve()
        await release.promise
      }
      return existing.has(filePath)
    }
    const events: WindowsPathSlowProbeEvent[] = []
    const env = { PATH: 'C:\\First;C:\\Second', SystemRoot: 'C:\\Windows' }
    const options = {
      cache: true,
      slowProbeLogThresholdMs: 10,
      onSlowProbe: (event: WindowsPathSlowProbeEvent) => events.push(event)
    }
    const firstPromise = resolveWindowsPathExecutableIfPresentAsync(
      'git',
      env,
      'win32',
      isFileAsync,
      { ...options, now: () => 1_000 }
    )
    await entered.promise
    await vi.advanceTimersByTimeAsync(30)
    release.resolve()
    const first = await firstPromise
    expect(first).toBe('C:\\First\\git.exe')
    expect(events).toContainEqual(
      expect.objectContaining({
        program: 'git',
        pathEntryIndex: 0,
        extension: '.exe',
        timedOut: false
      })
    )
    existing.delete('C:\\First\\git.exe')
    const second = await resolveWindowsPathExecutableIfPresentAsync(
      'git',
      env,
      'win32',
      isFileAsync,
      { ...options, now: () => 2_000 }
    )
    expect(second).toBe('C:\\Second\\git.exe')
  })
})
