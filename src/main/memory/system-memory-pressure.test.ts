import { describe, expect, it } from 'vitest'
import { readSystemMemoryLevel } from './system-memory-pressure'

const MIB = 1024

describe('readSystemMemoryLevel', () => {
  // Each platform's available memory field(s), in KiB as Electron reports them, against its thresholds.
  it.each([
    ['win32', { free: 300 * MIB, available: 9_000 * MIB }, 'critical'],
    ['win32', { free: 700 * MIB }, 'moderate'],
    ['win32', { free: 2_000 * MIB }, 'none'],
    ['win32', { free: 300 * MIB, swapTotal: 16_384 * MIB, swapFree: 4_096 * MIB }, 'critical'],
    ['win32', { free: 6_173 * MIB, swapTotal: 16_384 * MIB, swapFree: 180 * MIB }, 'critical'],
    ['win32', { free: 6_173 * MIB, swapTotal: 16_384 * MIB, swapFree: 0 }, 'critical'],
    ['win32', { free: 6_173 * MIB, swapTotal: 16_384 * MIB, swapFree: 600 * MIB }, 'moderate'],
    ['win32', { free: 6_173 * MIB, swapTotal: 16_384 * MIB, swapFree: 16_000 * MIB }, 'none'],
    ['win32', { free: 2_000 * MIB, swapTotal: 0, swapFree: 0 }, 'none'],
    ['win32', { free: 6_173 * MIB, swapTotal: 100 * MIB, swapFree: 200 * MIB }, 'none'],
    ['linux', { free: 100 * MIB, available: 2_000 * MIB }, 'none'],
    [
      'linux',
      { free: 9_000 * MIB, available: 2_000 * MIB, swapTotal: 8_192 * MIB, swapFree: 0 },
      'none'
    ],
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
})
