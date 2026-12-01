import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveGuestNativeProgram,
  resolveGuestNativeProgramAsync
} from './wsl-guest-windows-drive-path'

const tempDirs: string[] = []

describe('resolveGuestNativeProgramAsync', () => {
  afterEach(() => {
    vi.useRealTimers()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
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
          mounts,
          resolver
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
          mounts,
          resolver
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
        mounts,
        resolver
      )
    ).toBeNull()
    expect(fullPathProbes).toBe(2)
  })

  const itPosix = process.platform === 'win32' ? it.skip : it

  itPosix('shares default-resolver verdicts across sync/async calls and TTL', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T00:05:00Z'))

    const root = mkdtempSync(join(tmpdir(), 'orca-wsl-verdict-'))
    tempDirs.push(root)
    const nativeDir = join(root, 'native-bin')
    const winMount = join(root, 'mnt-c')
    const winBin = join(winMount, 'bin')
    mkdirSync(nativeDir, { recursive: true })
    mkdirSync(winBin, { recursive: true })

    // Async -> sync: remove the Windows shim after async populates the shared verdict; sync must reuse it.
    const cmdA = 'shared-async-first'
    const shimA = join(winBin, cmdA)
    writeFileSync(shimA, '#!/bin/sh\n')
    chmodSync(shimA, 0o755)
    const optsA = { pathEnv: `${nativeDir}:${winBin}`, homePath: root, platform: 'linux' as const }

    expect(await resolveGuestNativeProgramAsync(cmdA, optsA, [winMount])).toBeNull()
    unlinkSync(shimA)
    expect(resolveGuestNativeProgram(cmdA, optsA, undefined, [winMount])).toBeNull()

    // After TTL expiry, the removed shim is no longer reported as Windows-only.
    vi.advanceTimersByTime(30_001)
    expect(resolveGuestNativeProgram(cmdA, optsA, undefined, [winMount])).toBe(cmdA)

    // Sync -> async: remove the Windows shim after sync populates the shared verdict; async must reuse it.
    const cmdB = 'shared-sync-first'
    const shimB = join(winBin, cmdB)
    writeFileSync(shimB, '#!/bin/sh\n')
    chmodSync(shimB, 0o755)
    const optsB = { pathEnv: `${nativeDir}:${winBin}`, homePath: root, platform: 'linux' as const }

    expect(resolveGuestNativeProgram(cmdB, optsB, undefined, [winMount])).toBeNull()
    unlinkSync(shimB)
    expect(await resolveGuestNativeProgramAsync(cmdB, optsB, [winMount])).toBeNull()

    // After TTL expiry, async observes the removal.
    vi.advanceTimersByTime(30_001)
    expect(await resolveGuestNativeProgramAsync(cmdB, optsB, [winMount])).toBe(cmdB)
  })
})
