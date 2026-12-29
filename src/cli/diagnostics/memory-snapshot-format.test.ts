import { describe, expect, it } from 'vitest'
import type { MemorySnapshot } from '#shared/diagnostics/process-stats-types'
import { formatMemorySnapshot } from './memory-snapshot-format'

function makeSnapshot(overrides: Partial<MemorySnapshot> = {}): MemorySnapshot {
  return {
    app: {
      cpu: 1.2,
      memory: 1_073_741_824,
      main: { cpu: 0.4, memory: 268_435_456 },
      renderer: { cpu: 0.6, memory: 536_870_912 },
      other: { cpu: 0.2, memory: 268_435_456 },
      history: []
    },
    worktrees: [],
    host: {
      totalMemory: 34_359_738_368,
      freeMemory: 8_589_934_592,
      availableMemory: 17_179_869_184,
      availableMemorySource: 'free-memory',
      usedMemory: 17_179_869_184,
      memoryUsagePercent: 50,
      cpuCoreCount: 10,
      loadAverage1m: 1.5
    },
    processMemoryMetric: 'footprint',
    totalCpu: 1.2,
    totalMemory: 1_073_741_824,
    collectedAt: 1_700_000_000_000,
    ...overrides
  }
}

function withHost(overrides: Partial<MemorySnapshot['host']>): MemorySnapshot {
  const base = makeSnapshot()
  return { ...base, host: { ...base.host, ...overrides } }
}

describe('formatMemorySnapshot host CPU', () => {
  it('omits hostCpu when the host did not report it', () => {
    expect(formatMemorySnapshot(makeSnapshot())).not.toContain('hostCpu:')
  })

  it('prints measured idle as 0.0% and unmeasurable null as unavailable', () => {
    expect(formatMemorySnapshot(withHost({ cpuUsagePercent: 0 }))).toContain(
      'totalCpu: 1.2%\nhostCpu: 0.0%'
    )
    expect(formatMemorySnapshot(withHost({ cpuUsagePercent: null }))).toContain(
      'hostCpu: unavailable'
    )
  })

  it('prints a fractional reading with one decimal', () => {
    expect(formatMemorySnapshot(withHost({ cpuUsagePercent: 27.3 }))).toContain('hostCpu: 27.3%')
  })
})

describe('formatMemorySnapshot container CPU', () => {
  it('omits containerCpu when absent', () => {
    expect(formatMemorySnapshot(makeSnapshot())).not.toContain('containerCpu:')
  })

  it('prints a measured value with its limit and basis', () => {
    const output = formatMemorySnapshot(
      withHost({
        cpuUsagePercent: 10,
        containerCpuUsagePercent: 50,
        containerCpuLimitCores: 1.5,
        containerCpuLimitBasis: 'cgroup-v2-quota'
      })
    )
    expect(output).toContain('hostCpu: 10.0%\ncontainerCpu: 50.0% (1.5 cores, cgroup-v2-quota)')
  })

  it('prints measured container idle as 0.0%, never as unavailable', () => {
    const output = formatMemorySnapshot(
      withHost({
        containerCpuUsagePercent: 0,
        containerCpuLimitCores: 2,
        containerCpuLimitBasis: 'cgroup-v2-cpuset'
      })
    )
    expect(output).toContain('containerCpu: 0.0% (2 cores, cgroup-v2-cpuset)')
    expect(output).not.toContain('containerCpu: unavailable')
  })

  it('prints a sub-floor value like 0.075 as <0.1% instead of rounding to 0.1%', () => {
    const output = formatMemorySnapshot(
      withHost({
        containerCpuUsagePercent: 0.075,
        containerCpuLimitCores: 1,
        containerCpuLimitBasis: 'cgroup-v2-quota'
      })
    )
    expect(output).toContain('containerCpu: <0.1% (1 cores, cgroup-v2-quota)')
    expect(output).not.toContain('containerCpu: 0.1%')
  })

  it('prints tiny positive usage as <0.1%, distinct from true idle 0.0%', () => {
    const output = formatMemorySnapshot(
      withHost({
        containerCpuUsagePercent: 0.004,
        containerCpuLimitCores: 2,
        containerCpuLimitBasis: 'cgroup-v2-quota'
      })
    )
    expect(output).toContain('containerCpu: <0.1% (2 cores, cgroup-v2-quota)')
    expect(output).not.toContain('containerCpu: 0.0%')
  })

  it('prints unusable negative values as unavailable after a JSON round-trip', () => {
    const snapshot: MemorySnapshot = JSON.parse(
      JSON.stringify(
        withHost({
          cpuUsagePercent: -1,
          containerCpuUsagePercent: -1,
          containerCpuLimitCores: 2,
          containerCpuLimitBasis: 'cgroup-v2-quota'
        })
      )
    )
    const out = formatMemorySnapshot(snapshot)
    expect(out).toContain('hostCpu: unavailable')
    expect(out).toContain('containerCpu: unavailable')
  })

  it('prints NaN, Infinity and negative usage as unavailable and omits non-positive limits', () => {
    const out = formatMemorySnapshot(
      withHost({
        cpuUsagePercent: Number.NaN,
        containerCpuUsagePercent: Number.POSITIVE_INFINITY,
        containerCpuLimitCores: 0,
        containerCpuLimitBasis: 'cgroup-v2-quota'
      })
    )
    expect(out).toContain('hostCpu: unavailable')
    expect(out).toContain('containerCpu: unavailable')
    expect(out).not.toContain('cores')
  })

  it('keeps a valid hostCpu while sanitizing an invalid container reading', () => {
    const out = formatMemorySnapshot(
      withHost({
        cpuUsagePercent: 12.3,
        containerCpuUsagePercent: -1,
        containerCpuLimitCores: -2,
        containerCpuLimitBasis: 'cgroup-v2-quota'
      })
    )
    expect(out).toContain('hostCpu: 12.3%')
    expect(out).toContain('containerCpu: unavailable')
    expect(out).not.toContain('cores')
  })

  it('prints null as unavailable, never 0.0%', () => {
    const output = formatMemorySnapshot(
      withHost({
        containerCpuUsagePercent: null,
        containerCpuLimitCores: null,
        containerCpuLimitBasis: 'unavailable'
      })
    )
    expect(output).toContain('containerCpu: unavailable')
    expect(output).not.toContain('containerCpu: 0.0%')
  })
})
