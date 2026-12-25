import { describe, expect, it } from 'vitest'
import { cpuPercentagesBetween, snapshotCpu } from './app-cpu-usage'

const MINUTE = 60_000
const metric = (pid: number, type: string, seconds?: number, creationTime = 0) => ({
  pid,
  type,
  creationTime,
  cpu: { percentCPUUsage: 0, cumulativeCPUUsage: seconds }
})
const NONE = new Set<number>()

describe('cpuPercentagesBetween', () => {
  it('averages the CPU time each role used within the window', () => {
    const start = snapshotCpu(
      [metric(1, 'Browser', 100), metric(2, 'Tab', 50), metric(3, 'GPU', 10)],
      NONE,
      0
    )
    const end = snapshotCpu(
      [
        metric(1, 'Browser', 106),
        metric(2, 'Tab', 53),
        // Opened within the window.
        metric(4, 'Tab', 3),
        metric(3, 'GPU', 10.6),
        metric(5, 'Utility', 1000)
      ],
      NONE,
      10 * MINUTE
    )
    expect(cpuPercentagesBetween(start, end)).toEqual({
      windowMinutes: 10,
      main: 1,
      renderer: 1,
      gpu: 0.1
    })
  })

  it('leaves out pages of the built-in browser', () => {
    const start = snapshotCpu([metric(2, 'Tab', 0)], new Set([2]), 0)
    const end = snapshotCpu([metric(2, 'Tab', 600)], new Set([2]), 10 * MINUTE)
    expect(cpuPercentagesBetween(start, end)?.renderer).toBe(0)
  })

  it('counts a restarted GPU process that got the same pid from zero', () => {
    const start = snapshotCpu([metric(3, 'GPU', 500)], NONE, 0)
    const end = snapshotCpu([metric(3, 'GPU', 600, MINUTE)], NONE, 10 * MINUTE)
    expect(cpuPercentagesBetween(start, end)?.gpu).toBe(100)
  })

  it('has no answer without CPU times or time', () => {
    const empty = snapshotCpu([metric(1, 'Browser')], NONE, 0)
    expect(empty.secondsByPid.size).toBe(0)
    expect(cpuPercentagesBetween(empty, { ...empty, at: 59_000 })).toBeNull()
  })
})
