import { describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import { readSystemMemoryLevel } from './system-memory-pressure'

const MIB = 1024

describe('readSystemMemoryLevel', () => {
  // Each platform's available-physical field, in KiB as Electron reports it, against its thresholds.
  it.each([
    ['win32', { free: 300 * MIB, available: 9_000 * MIB }, 'critical'],
    ['win32', { free: 700 * MIB }, 'moderate'],
    ['win32', { free: 2_000 * MIB }, 'none'],
    ['linux', { free: 100 * MIB, available: 2_000 * MIB }, 'none'],
    ['linux', { free: 9_000 * MIB, available: 300 * MIB }, 'critical'],
    ['darwin', { free: 300 * MIB, fileBacked: 400 * MIB }, 'critical'],
    ['darwin', { free: 300 * MIB, fileBacked: 600 * MIB }, 'moderate'],
    ['darwin', { free: 300 * MIB }, 'none'],
    ['freebsd', { free: 0 }, 'none']
  ] as const)('%s %j reads %s', (platform, info, level) => {
    expect(readSystemMemoryLevel(platform, () => info)).toBe(level)
  })

  it('never reports pressure when the reading fails', () => {
    expect(
      readSystemMemoryLevel('win32', () => {
        throw new Error('unavailable')
      })
    ).toBe('none')
  })

  // The default reader falls back to Node's freemem on hosts without Electron's getSystemMemoryInfo
  // (e.g. orcad), so the memory gate still reports pressure there rather than silently never running.
  it.each([
    ['linux', 300 * 1024 * 1024, 'critical'],
    ['linux', 700 * 1024 * 1024, 'moderate'],
    ['linux', 2 * 1024 * 1024 * 1024, 'none'],
    ['darwin', 700 * 1024 * 1024, 'critical'],
    ['win32', 300 * 1024 * 1024, 'critical']
  ] as const)('falls back to Node freemem on %s (%d bytes)', (platform, freeBytes, level) => {
    const freemem = vi.spyOn(os, 'freemem').mockReturnValue(freeBytes)
    const totalmem = vi.spyOn(os, 'totalmem').mockReturnValue(16 * 1024 ** 3)
    try {
      expect(readSystemMemoryLevel(platform)).toBe(level)
    } finally {
      freemem.mockRestore()
      totalmem.mockRestore()
    }
  })
})
