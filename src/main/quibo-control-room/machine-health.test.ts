import { describe, expect, it } from 'vitest'
import {
  parseDarwinSwapUsageGb,
  parseDarwinVmStatAvailableBytes,
  parseDfRootGb,
  parseTopCpuProcesses
} from './machine-health'

describe('parseDarwinVmStatAvailableBytes', () => {
  it('sums free, inactive, speculative, and purgeable pages using reported page size', () => {
    const sample = [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages free:                               67925.',
      'Pages active:                            362957.',
      'Pages inactive:                          365847.',
      'Pages speculative:                        10052.',
      'Pages throttled:                              0.',
      'Pages wired down:                        164552.',
      'Pages purgeable:                           7285.'
    ].join('\n')
    const bytes = parseDarwinVmStatAvailableBytes(sample)
    expect(bytes).toBe((67925 + 365847 + 10052 + 7285) * 16384)
  })
  it('returns null when output has no recognized page counters', () => {
    expect(parseDarwinVmStatAvailableBytes('unexpected output')).toBeNull()
  })
})

describe('parseDarwinSwapUsageGb', () => {
  it('parses megabyte swap figures into gigabytes', () => {
    expect(
      parseDarwinSwapUsageGb(
        'vm.swapusage: total = 4096.00M  used = 3372.62M  free = 723.38M  (encrypted)'
      )
    ).toEqual({ totalGb: 4, usedGb: 3.3 })
  })
})

describe('parseDfRootGb', () => {
  it('parses df -k / output into gigabytes', () => {
    const sample = [
      'Filesystem     1024-blocks      Used Available Capacity  Mounted on',
      '/dev/disk3s3s1   239075328  10485760  17825792    38%    /'
    ].join('\n')
    expect(parseDfRootGb(sample)).toEqual({ totalGb: 228, usedGb: 10, freeGb: 17 })
  })
})

describe('parseTopCpuProcesses', () => {
  it('extracts top CPU processes with basename commands', () => {
    const sample = [
      '  PID  %CPU %MEM COMM',
      '76982  88.9  1.4 /usr/bin/Python',
      '54743  10.9  1.3 claude',
      ' 1017   6.0  0.2 herdr'
    ].join('\n')
    expect(parseTopCpuProcesses(sample, 2)).toEqual([
      { pid: 76982, command: 'Python', cpuPercent: 88.9, memPercent: 1.4 },
      { pid: 54743, command: 'claude', cpuPercent: 10.9, memPercent: 1.3 }
    ])
  })
})
