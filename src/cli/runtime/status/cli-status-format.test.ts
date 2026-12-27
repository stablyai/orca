import { describe, expect, it } from 'vitest'
import type { CliStatusResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { formatCliStatus } from './cli-status-format'

const GB = 1024 ** 3
const status: CliStatusResult = {
  app: { running: true, pid: 42 },
  runtime: { state: 'ready', reachable: true, runtimeId: 'runtime-1' },
  graph: { state: 'ready' }
}
const hostCapacity: NonNullable<CliStatusResult['hostCapacity']> = {
  cpuCores: 12,
  loadAvg: [1.42, 1.1, 0.9],
  memoryTotalBytes: 32 * GB,
  memoryFreeBytes: 14.2 * GB,
  activeAgentCount: 2,
  sampledAt: 1_800_000_000_000
}
const capacityLines = (result: CliStatusResult) =>
  formatCliStatus(result)
    .split('\n')
    .filter((line) => line.startsWith('Capacity:'))

describe('formatCliStatus capacity', () => {
  it('summarizes the host on one line', () => {
    expect(capacityLines({ ...status, hostCapacity })).toEqual([
      'Capacity: 12 cores, 14.2 / 32.0 GB free, load 1.42, 2 active agents'
    ])
  })

  it('omits the load a Windows host does not have', () => {
    const windows = { ...hostCapacity, loadAvg: null, activeAgentCount: 1 }
    expect(capacityLines({ ...status, hostCapacity: windows })).toEqual([
      'Capacity: 12 cores, 14.2 / 32.0 GB free, 1 active agent'
    ])
  })

  it('prints no line for an older host', () => {
    expect(capacityLines(status)).toEqual([])
  })
})
