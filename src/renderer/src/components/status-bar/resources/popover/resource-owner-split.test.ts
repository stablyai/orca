import { describe, expect, it } from 'vitest'
import type { MemorySnapshot } from '../../../../../../shared/diagnostics/process-stats-types'
import { splitSnapshotByOwner } from './resource-owner-split'

function makeSnapshot(overrides: Partial<MemorySnapshot> = {}): MemorySnapshot {
  return {
    app: {
      cpu: 1,
      memory: 1_500_000_000,
      main: { cpu: 0.4, memory: 500_000_000 },
      renderer: { cpu: 0.5, memory: 800_000_000 },
      other: { cpu: 0.1, memory: 200_000_000 },
      history: []
    },
    worktrees: [],
    host: {
      totalMemory: 32_000_000_000,
      freeMemory: 8_000_000_000,
      availableMemory: 12_000_000_000,
      availableMemorySource: 'free-memory',
      usedMemory: 20_000_000_000,
      memoryUsagePercent: 62.5,
      cpuCoreCount: 10,
      loadAverage1m: 1.5
    },
    processMemoryMetric: 'footprint',
    totalCpu: 1,
    totalMemory: 1_500_000_000,
    collectedAt: 1,
    ...overrides
  }
}

describe('splitSnapshotByOwner browser attribution', () => {
  it('omits browsers when browserProcesses is absent or zero', () => {
    const withoutBrowsers = splitSnapshotByOwner(makeSnapshot(), [], new Set())
    expect(withoutBrowsers.browsers).toBeUndefined()
    expect(withoutBrowsers.orca.memory).toBe(1_500_000_000)

    const zeroBrowsers = splitSnapshotByOwner(
      makeSnapshot({ browserProcesses: { cpu: 0, memory: 0 } }),
      [],
      new Set()
    )
    expect(zeroBrowsers.browsers).toBeUndefined()
  })

  it('attributes browserProcesses to browsers without counting them under orca or agents', () => {
    const split = splitSnapshotByOwner(
      makeSnapshot({
        browserProcesses: { cpu: 4, memory: 3_600_000_000 },
        agentProcesses: { cpu: 2, memory: 2_000_000_000 }
      }),
      [],
      new Set()
    )
    expect(split).toEqual({
      orca: { memory: 1_500_000_000 },
      browsers: { memory: 3_600_000_000 },
      agents: { memory: 2_000_000_000 },
      yourProcesses: { memory: 0 }
    })
  })
})
