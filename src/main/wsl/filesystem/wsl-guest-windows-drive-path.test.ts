import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveGuestNativeProgramAsync } from './wsl-guest-windows-drive-path'

describe('resolveGuestNativeProgramAsync', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('caches negative/Windows-only full-PATH verdicts for 30s and deduplicates concurrent misses', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))

    let fullPathProbes = 0
    const pathEnv = '/usr/local/bin:/usr/bin:/mnt/c/Windows/System32:/mnt/c/Users/test/bin'
    const mounts = ['/mnt/c']

    const resolver = async (
      command: string,
      options: { pathEnv?: string | null } = {}
    ): Promise<string> => {
      if ((options.pathEnv ?? '').includes('/mnt/c')) {
        fullPathProbes += 1
        await Promise.resolve()
        return `/mnt/c/Users/test/bin/${command}.exe`
      }
      return command
    }

    // 100 concurrent misses share one full-PATH probe.
    const concurrent = await Promise.all(
      Array.from({ length: 100 }, () =>
        resolveGuestNativeProgramAsync(
          'codex',
          { pathEnv, homePath: '/home/test' },
          resolver,
          mounts
        )
      )
    )
    expect(concurrent.every((result) => result === null)).toBe(true)
    expect(fullPathProbes).toBe(1)

    // 100 sequential misses within the 30s TTL reuse the cached verdict.
    for (let i = 0; i < 100; i += 1) {
      expect(
        await resolveGuestNativeProgramAsync(
          'codex',
          { pathEnv, homePath: '/home/test' },
          resolver,
          mounts
        )
      ).toBeNull()
    }
    expect(fullPathProbes).toBe(1)

    // Advancing past the 30s TTL triggers one fresh full-PATH probe.
    vi.advanceTimersByTime(30_001)
    expect(
      await resolveGuestNativeProgramAsync(
        'codex',
        { pathEnv, homePath: '/home/test' },
        resolver,
        mounts
      )
    ).toBeNull()
    expect(fullPathProbes).toBe(2)
  })
})
