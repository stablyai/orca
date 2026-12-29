import type * as NodeFs from 'node:fs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Pass-through, so a test can fail one marker read while the durable replace still works.
const fsReads = vi.hoisted(() => ({ failNextMarkerRead: false }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const readFileSyncWithFault = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (fsReads.failNextMarkerRead && String(args[0]).endsWith('gpu-preference.json')) {
      fsReads.failNextMarkerRead = false
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    }
    return actual.readFileSync(...args)
  }) as typeof actual.readFileSync
  return {
    ...actual,
    default: { ...actual, readFileSync: readFileSyncWithFault },
    readFileSync: readFileSyncWithFault
  }
})
import {
  GPU_PREFERENCE_MARKER_FILE,
  gpuPreferenceChromiumSwitch,
  invalidateGpuPreferenceMarker,
  parseGpuPreferenceMarker,
  serializeGpuPreferenceMarker,
  writeGpuPreferenceMarker
} from './gpu-preference-marker'

describe('gpu preference marker', () => {
  it('round-trips each preference for its own profile only', () => {
    for (const preference of ['auto', 'low-power', 'high-performance'] as const) {
      const text = serializeGpuPreferenceMarker(new Map([['local-default', preference]]))
      expect(parseGpuPreferenceMarker(text, 'local-default')).toBe(preference)
      expect(parseGpuPreferenceMarker(text, 'other-profile')).toBeNull()
    }
  })

  it('keeps a separate entry per profile', () => {
    const text = serializeGpuPreferenceMarker(
      new Map([
        ['work', 'high-performance'],
        ['home', 'low-power']
      ] as const)
    )
    expect(parseGpuPreferenceMarker(text, 'work')).toBe('high-performance')
    expect(parseGpuPreferenceMarker(text, 'home')).toBe('low-power')
  })

  it('still reads a single-profile v1 marker', () => {
    const text = '{"schemeVersion":1,"preference":"low-power","profileId":"p"}'
    expect(parseGpuPreferenceMarker(text, 'p')).toBe('low-power')
    expect(parseGpuPreferenceMarker(text, 'q')).toBeNull()
  })

  it('rejects malformed or unknown markers and entries', () => {
    expect(parseGpuPreferenceMarker('', 'p')).toBeNull()
    expect(parseGpuPreferenceMarker('{', 'p')).toBeNull()
    expect(parseGpuPreferenceMarker('null', 'p')).toBeNull()
    expect(
      parseGpuPreferenceMarker('{"schemeVersion":1,"preference":"turbo","profileId":"p"}', 'p')
    ).toBeNull()
    expect(parseGpuPreferenceMarker('{"schemeVersion":1,"preference":"low-power"}', 'p')).toBeNull()
    expect(
      parseGpuPreferenceMarker('{"schemeVersion":2,"preference":"low-power","profileId":"p"}', 'p')
    ).toBeNull()
    expect(
      parseGpuPreferenceMarker('{"schemeVersion":2,"preferences":{"p":"turbo"}}', 'p')
    ).toBeNull()
    expect(
      parseGpuPreferenceMarker('{"schemeVersion":3,"preferences":{"p":"low-power"}}', 'p')
    ).toBeNull()
  })
})

describe('gpu preference marker file', () => {
  let userDataPath: string
  const marker = (): string => join(userDataPath, GPU_PREFERENCE_MARKER_FILE)
  const read = (profileId: string): string | null =>
    parseGpuPreferenceMarker(readFileSync(marker(), 'utf-8'), profileId)

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-gpu-marker-'))
  })

  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('writing one profile keeps the other profiles, so a profile switch finds its own choice', () => {
    writeGpuPreferenceMarker(userDataPath, 'high-performance', 'work')
    writeGpuPreferenceMarker(userDataPath, 'low-power', 'home')
    expect(read('work')).toBe('high-performance')
    expect(read('home')).toBe('low-power')
  })

  it('upgrades a v1 marker without losing its profile', () => {
    writeFileSync(marker(), '{"schemeVersion":1,"preference":"low-power","profileId":"old"}')
    writeGpuPreferenceMarker(userDataPath, 'high-performance', 'new')
    expect(read('old')).toBe('low-power')
    expect(read('new')).toBe('high-performance')
  })

  it('invalidation drops only that profile, and the file once it is empty', () => {
    writeGpuPreferenceMarker(userDataPath, 'high-performance', 'work')
    writeGpuPreferenceMarker(userDataPath, 'low-power', 'home')
    invalidateGpuPreferenceMarker(userDataPath, 'work')
    expect(read('work')).toBeNull()
    expect(read('home')).toBe('low-power')
    invalidateGpuPreferenceMarker(userDataPath, 'home')
    expect(existsSync(marker())).toBe(false)
  })

  it('invalidation fails on an unreadable marker instead of keeping a stale entry', () => {
    mkdirSync(marker())
    expect(() => invalidateGpuPreferenceMarker(userDataPath, 'work')).toThrow()
  })

  it('a write never replaces a marker it could not read, so other profiles keep their entries', () => {
    writeGpuPreferenceMarker(userDataPath, 'high-performance', 'work')
    const before = readFileSync(marker(), 'utf-8')
    fsReads.failNextMarkerRead = true
    expect(() => writeGpuPreferenceMarker(userDataPath, 'low-power', 'home')).not.toThrow()
    expect(fsReads.failNextMarkerRead).toBe(false)
    expect(readFileSync(marker(), 'utf-8')).toBe(before)
    expect(read('work')).toBe('high-performance')
  })

  it('invalidation of a missing marker is a no-op', () => {
    expect(() => invalidateGpuPreferenceMarker(userDataPath, 'work')).not.toThrow()
  })

  it('invalidating a profile without an entry leaves the marker alone', () => {
    writeGpuPreferenceMarker(userDataPath, 'low-power', 'home')
    invalidateGpuPreferenceMarker(userDataPath, 'work')
    expect(read('home')).toBe('low-power')
  })
})

describe('gpuPreferenceChromiumSwitch', () => {
  it('forces the chosen GPU on Windows and macOS only', () => {
    for (const platform of ['win32', 'darwin'] as const) {
      expect(gpuPreferenceChromiumSwitch('low-power', platform)).toBe('force_low_power_gpu')
      expect(gpuPreferenceChromiumSwitch('high-performance', platform)).toBe(
        'force_high_performance_gpu'
      )
      expect(gpuPreferenceChromiumSwitch('auto', platform)).toBeNull()
    }
    expect(gpuPreferenceChromiumSwitch('high-performance', 'linux')).toBeNull()
  })
})
