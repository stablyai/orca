import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearWindowsPathExecutableCache,
  invalidateWindowsPathExecutableIfMatch,
  resolveWindowsPathExecutable,
  resolveWindowsPathExecutableAsync,
  resolveWindowsPathExecutableIfPresentAsync,
  type WindowsPathSlowProbeEvent
} from './windows-path-executable'
import { probeFileInWorker } from './windows-path-probe-worker'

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

  it('probes files in an isolated worker thread without touching the shared libuv pool', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-probe-worker-'))
    const filePath = join(dir, 'git.exe')
    const subDir = join(dir, 'subdir')
    try {
      writeFileSync(filePath, '')
      mkdirSync(subDir)

      expect(await probeFileInWorker(filePath).promise).toBe(true)
      expect(await probeFileInWorker(join(dir, 'missing.exe')).promise).toBe(false)
      expect(await probeFileInWorker(subDir).promise).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not starve a healthy 5th Git directory after 4 distinct stalled PATH directories', async () => {
    vi.useFakeTimers()
    const env = {
      PATH: 'Z:\\Hung1;Z:\\Hung2;Z:\\Hung3;Z:\\Hung4;C:\\Git\\cmd',
      SystemRoot: 'C:\\Windows'
    }
    let now = 1_000
    const hungStarted: string[] = []
    const isFile = vi.fn(async (p: string) => {
      if (p.startsWith('Z:\\Hung')) {
        hungStarted.push(p)
        return new Promise<boolean>(() => {})
      }
      return p === 'C:\\Git\\cmd\\git.exe'
    })

    const lookup = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
      cache: true,
      now: () => now,
      probeTimeoutMs: 2_000,
      stalledDirTtlMs: 60_000,
      onSlowProbe: () => {}
    })
    for (let step = 0; step < 4; step += 1) {
      await vi.advanceTimersByTimeAsync(2_000)
    }
    expect(await lookup).toBe('C:\\Git\\cmd\\git.exe')
    expect(hungStarted).toEqual([
      'Z:\\Hung1\\git.com',
      'Z:\\Hung2\\git.com',
      'Z:\\Hung3\\git.com',
      'Z:\\Hung4\\git.com'
    ])

    // Next TTL cycle skips all 4 stalled directories immediately and resolves the healthy 5th dir.
    now += 6_000
    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 2_000,
        stalledDirTtlMs: 60_000,
        onSlowProbe: () => {}
      })
    ).toBe('C:\\Git\\cmd\\git.exe')
    expect(hungStarted).toHaveLength(4)
  })

  it('retains global probe slots until underlying probes settle instead of releasing on timeout', async () => {
    vi.useFakeTimers()
    const env = { PATH: 'Z:\\Hung1;Z:\\Hung2;C:\\Git\\cmd', SystemRoot: 'C:\\Windows' }
    let now = 1_000
    const started: string[] = []
    const releases = new Map<string, (exists: boolean) => void>()
    const isFile = vi.fn((p: string) => {
      started.push(p)
      if (p.startsWith('Z:\\Hung')) {
        return new Promise<boolean>((resolve) => {
          releases.set(p, resolve)
        })
      }
      return Promise.resolve(p === 'C:\\Git\\cmd\\git.exe')
    })

    const first = resolveWindowsPathExecutableIfPresentAsync('git', env, 'win32', isFile, {
      cache: true,
      now: () => now,
      probeTimeoutMs: 2_000,
      stalledDirTtlMs: 60_000,
      maxConcurrentProbes: 2,
      onSlowProbe: () => {}
    })
    // Both slots are occupied by Hung1 and Hung2; C:\Git\cmd and System32 time out waiting for a slot.
    for (let step = 0; step < 4; step += 1) {
      await vi.advanceTimersByTimeAsync(2_000)
    }
    expect(await first).toBeNull()
    expect(started).toEqual(['Z:\\Hung1\\git.com', 'Z:\\Hung2\\git.com'])

    // Once Hung1 settles, its slot frees and healthy C:\Git\cmd was never poisoned with cooldown.
    releases.get('Z:\\Hung1\\git.com')?.(false)
    await Promise.resolve()
    await Promise.resolve()

    now += 1_000
    expect(
      await resolveWindowsPathExecutableIfPresentAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 2_000,
        stalledDirTtlMs: 60_000,
        maxConcurrentProbes: 2,
        onSlowProbe: () => {}
      })
    ).toBe('C:\\Git\\cmd\\git.exe')
    expect(started).toEqual([
      'Z:\\Hung1\\git.com',
      'Z:\\Hung2\\git.com',
      'C:\\Git\\cmd\\git.com',
      'C:\\Git\\cmd\\git.exe'
    ])
  })

  it('canonicalizes equivalent directory spellings, drive roots, and UNC roots for probe keys', async () => {
    vi.useFakeTimers()
    const slowEvents: WindowsPathSlowProbeEvent[] = []
    const probed: string[] = []
    const isFile = vi.fn((p: string) => {
      probed.push(p)
      if (
        p.startsWith('Z:\\HungShare\\') ||
        p.startsWith('C:\\git.') ||
        p.startsWith('\\\\server\\share\\')
      ) {
        return new Promise<boolean>(() => {})
      }
      return Promise.resolve(p === 'C:\\Git\\cmd\\git.exe')
    })

    // Relative entries remain filtered; equivalent spellings of Z:\HungShare stall only once.
    const spellingsLookup = resolveWindowsPathExecutableAsync(
      'git',
      {
        PATH: '.;relative\\bin;Z:\\HungShare;Z:/HungShare;Z:\\HungShare\\.;Z:\\HungShare\\sub\\..;C:\\Git\\cmd',
        SystemRoot: 'C:\\Windows'
      },
      'win32',
      isFile,
      { cache: true, probeTimeoutMs: 2_000, onSlowProbe: (event) => slowEvents.push(event) }
    )
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await spellingsLookup).toBe('C:\\Git\\cmd\\git.exe')
    expect(probed.filter((p) => p.includes('HungShare'))).toEqual(['Z:\\HungShare\\git.com'])
    expect(probed.some((p) => p.includes('relative'))).toBe(false)
    expect(slowEvents).toHaveLength(1)

    // Drive roots (C:\, C:/, C:\.) and UNC roots (\\server\share, \\server\share\, //server/share/sub/..)
    // each canonicalize to a single probe/cooldown key.
    clearWindowsPathExecutableCache()
    probed.length = 0
    slowEvents.length = 0
    const rootsLookup = resolveWindowsPathExecutableAsync(
      'git',
      {
        PATH: 'C:\\;C:/;C:\\.;\\\\server\\share;\\\\server\\share\\;//server/share/sub/..;C:\\Git\\cmd',
        SystemRoot: 'C:\\Windows'
      },
      'win32',
      isFile,
      { cache: true, probeTimeoutMs: 2_000, onSlowProbe: (event) => slowEvents.push(event) }
    )
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await rootsLookup).toBe('C:\\Git\\cmd\\git.exe')
    expect(probed.filter((p) => p === 'C:\\git.com')).toHaveLength(1)
    expect(probed.filter((p) => p === '\\\\server\\share\\git.com')).toHaveLength(1)
    expect(slowEvents).toHaveLength(2)
  })

  it('invalidates only a matching warm cache entry on ENOENT without re-statting warm hits', async () => {
    const existing = new Set(['C:\\First\\git.exe', 'C:\\Second\\git.exe'])
    const isFile = vi.fn(async (p: string) => existing.has(p))
    const env = { PATH: 'C:\\First;C:\\Second', SystemRoot: 'C:\\Windows' }
    let now = 1_000

    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\First\\git.exe')
    const afterFirst = isFile.mock.calls.length

    // Non-matching path leaves the warm cache intact (0 stat calls).
    expect(invalidateWindowsPathExecutableIfMatch('git', 'C:\\Other\\git.exe', env, 'win32')).toBe(
      false
    )
    now += 1_000
    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\First\\git.exe')
    expect(isFile.mock.calls.length).toBe(afterFirst)

    // After the cached binary disappears and spawn reports ENOENT, invalidation drops the stale
    // entry so the next lookup immediately discovers the surviving installation within the 5 s TTL.
    existing.delete('C:\\First\\git.exe')
    expect(invalidateWindowsPathExecutableIfMatch('git', 'c:\\first\\git.exe', env, 'win32')).toBe(
      true
    )
    now += 1_000
    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\Second\\git.exe')
  })

  it('prevents a pre-invalidation in-flight lookup from being joined or repopulating the cache', async () => {
    vi.useFakeTimers()
    const existing = new Set(['C:\\First\\git.exe', 'C:\\Second\\git.exe'])
    let holdFirstProbe = false
    let markStaleProbeStarted: (() => void) | undefined
    let releaseStaleProbe: ((exists: boolean) => void) | undefined
    const staleProbeStarted = new Promise<void>((resolve) => {
      markStaleProbeStarted = resolve
    })
    const isFile = vi.fn(async (p: string) => {
      if (holdFirstProbe && p === 'C:\\First\\git.exe') {
        holdFirstProbe = false
        markStaleProbeStarted?.()
        return new Promise<boolean>((resolve) => {
          releaseStaleProbe = resolve
        })
      }
      return existing.has(p)
    })
    const env = { PATH: 'C:\\First;C:\\Second', SystemRoot: 'C:\\Windows' }
    let now = 1_000

    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\First\\git.exe')

    // Expire TTL while leaving the old entry in the map, then hold a re-probe in flight.
    now += 6_000
    holdFirstProbe = true
    const staleInFlight = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
      cache: true,
      now: () => now,
      probeTimeoutMs: 5_000,
      onSlowProbe: () => {}
    })
    await staleProbeStarted
    try {
      existing.delete('C:\\First\\git.exe')
      expect(
        invalidateWindowsPathExecutableIfMatch('git', 'C:\\First\\git.exe', env, 'win32')
      ).toBe(true)

      // Post-invalidation lookup must not join staleInFlight; once it falls past the blocked dir
      // wait, it discovers and caches the surviving binary while staleInFlight is still pending.
      const recovery = resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now,
        probeTimeoutMs: 25,
        onSlowProbe: () => {}
      })
      await vi.advanceTimersByTimeAsync(25)
      expect(await recovery).toBe('C:\\Second\\git.exe')

      // Settling the pre-invalidation lookup must not overwrite the recovered entry.
      releaseStaleProbe?.(true)
      expect(await staleInFlight).toBe('C:\\First\\git.exe')

      now += 1_000
      const callsBeforeWarmHit = isFile.mock.calls.length
      expect(
        await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
          cache: true,
          now: () => now
        })
      ).toBe('C:\\Second\\git.exe')
      expect(isFile.mock.calls.length).toBe(callsBeforeWarmHit)
    } finally {
      releaseStaleProbe?.(false)
    }
  })
})
