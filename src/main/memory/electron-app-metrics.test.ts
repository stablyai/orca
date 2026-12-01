import { describe, expect, it, vi } from 'vitest'
import { bucketElectronMetrics, readElectronAppMetrics } from './electron-app-metrics'
import type { ProcIndex } from './process-index'

function makeProcIndex(
  rows: { pid: number; cpu?: number; memory: number; privateMemory?: number }[],
  hasPrivateMemory = false
): ProcIndex {
  return {
    byPid: new Map(
      rows.map((row) => [
        row.pid,
        {
          pid: row.pid,
          ppid: 1,
          cpu: row.cpu ?? 0,
          memory: row.memory,
          ...(row.privateMemory === undefined ? {} : { privateMemory: row.privateMemory })
        }
      ])
    ),
    childrenOf: new Map(),
    memoryMetric: hasPrivateMemory ? 'working-set' : 'footprint',
    hasPrivateMemory
  }
}

describe('bucketElectronMetrics', () => {
  it('separates embedded browser renderers from app.renderer while keeping main, UI renderer, GPU, and daemon in app', () => {
    const index = makeProcIndex([
      { pid: 10, memory: 400_000_000 }, // Browser (main)
      { pid: 20, memory: 900_000_000 }, // Orca UI renderer
      { pid: 30, memory: 1_500_000_000 }, // Embedded browser tab renderer
      { pid: 31, memory: 800_000_000 }, // Second embedded browser tab renderer
      { pid: 40, memory: 200_000_000 }, // GPU helper
      { pid: 50, cpu: 1.5, memory: 100_000_000 } // Detached terminal daemon
    ])

    const result = bucketElectronMetrics(
      [
        { pid: 10, type: 'Browser', cpu: { percentCPUUsage: 2 } },
        { pid: 20, type: 'Tab', cpu: { percentCPUUsage: 3 } },
        { pid: 30, type: 'Tab', cpu: { percentCPUUsage: 4 } },
        { pid: 31, type: 'Renderer', cpu: { percentCPUUsage: 1 } },
        { pid: 40, type: 'GPU', cpu: { percentCPUUsage: 0.5 } }
      ],
      index,
      new Set([30, 31]),
      50
    )

    expect(result.app.main).toEqual({ cpu: 2, memory: 400_000_000 })
    expect(result.app.renderer).toEqual({ cpu: 3, memory: 900_000_000 })
    expect(result.app.other).toEqual({ cpu: 2, memory: 300_000_000 })
    expect(result.app.memory).toBe(1_600_000_000)
    expect(result.app.cpu).toBe(7)
    expect(result.browser).toEqual({ cpu: 5, memory: 2_300_000_000 })
    expect(result.hasBrowserProcesses).toBe(true)
  })

  it('tracks Windows privateMemory commit on paged-out browser renderers even when working set is zero', () => {
    const index = makeProcIndex(
      [
        { pid: 10, memory: 100_000_000, privateMemory: 120_000_000 },
        { pid: 30, memory: 0, privateMemory: 250_000_000 }
      ],
      true
    )

    const result = bucketElectronMetrics(
      [
        { pid: 10, type: 'Browser', cpu: { percentCPUUsage: 1 }, memory: { workingSetSize: 0 } },
        { pid: 30, type: 'Tab', cpu: { percentCPUUsage: 0 }, memory: { workingSetSize: 0 } }
      ],
      index,
      new Set([30]),
      null
    )

    expect(result.hasBrowserProcesses).toBe(true)
    expect(result.browser).toEqual({ cpu: 0, memory: 0, privateMemory: 250_000_000 })
  })

  it('skips getBrowserRendererPids on headless Node hosts with empty app metrics', () => {
    const getBrowserRendererPids = vi.fn(() => new Set([99]))
    const result = readElectronAppMetrics(
      { getAppMetrics: () => [], getBrowserRendererPids },
      makeProcIndex([])
    )
    expect(getBrowserRendererPids).not.toHaveBeenCalled()
    expect(result.hasBrowserProcesses).toBe(false)
  })
})

describe('appComplete', () => {
  const metrics = [
    { pid: 10, type: 'Browser', memory: { workingSetSize: 100 } },
    { pid: 30, type: 'Tab', memory: { workingSetSize: 100 } }
  ]
  const browserPids = new Set([30])

  it('is true only when every Orca process and the known daemon had a host reading', () => {
    const full = makeProcIndex([
      { pid: 10, memory: 400 },
      { pid: 50, memory: 100 }
    ])
    expect(bucketElectronMetrics(metrics, full, browserPids, 50).appComplete).toBe(true)
    // Browser pages are not Orca's, so a missing page row doesn't matter.
    expect(bucketElectronMetrics(metrics, full, browserPids, null).appComplete).toBe(true)
  })

  it('is false for a missing Orca row, an RSS stand-in, or a known daemon with no row', () => {
    expect(bucketElectronMetrics(metrics, makeProcIndex([]), browserPids, null).appComplete).toBe(
      false
    )
    const approximate = makeProcIndex([{ pid: 10, memory: 400 }])
    const row = approximate.byPid.get(10)
    if (row) {
      row.memoryApproximate = true
    }
    expect(bucketElectronMetrics(metrics, approximate, browserPids, null).appComplete).toBe(false)
    expect(
      bucketElectronMetrics(metrics, makeProcIndex([{ pid: 10, memory: 400 }]), browserPids, 50)
        .appComplete
    ).toBe(false)
    // A daemon row reading zero bytes is not a reading.
    expect(
      bucketElectronMetrics(
        metrics,
        makeProcIndex([
          { pid: 10, memory: 400 },
          { pid: 50, memory: 0 }
        ]),
        browserPids,
        50
      ).appComplete
    ).toBe(false)
  })
})
