import { act } from '@testing-library/react'
import { vi } from 'vitest'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'

/** Stubs window.api's activity relay and the panel snapshot path for useStatusBarOrcaMemory tests. */
export function installFakeSnapshotApi(read: () => Promise<MemorySnapshot>) {
  const fake = {
    reads: vi.fn((_admission?: unknown) => read()),
    activeListeners: 0,
    setActive: (_active: boolean): void => {}
  }
  vi.stubGlobal('api', {
    ui: {
      isWindowActive: () => Promise.resolve(false),
      onWindowActiveChanged: (callback: (active: boolean) => void) => {
        fake.activeListeners++
        fake.setActive = callback
        return () => {
          fake.activeListeners--
        }
      }
    },
    memory: { getSnapshot: fake.reads }
  })
  return fake
}

/** Only the fields the status bar reads. */
export function snapshotOf(orcaBytes: number, collectedAt = Date.now()): MemorySnapshot {
  const zero = { cpu: 0, memory: 0 }
  return {
    app: {
      cpu: 0,
      memory: orcaBytes,
      main: zero,
      renderer: zero,
      other: zero,
      complete: true,
      sampledAt: collectedAt,
      history: []
    },
    worktrees: [],
    host: {
      totalMemory: 0,
      freeMemory: 0,
      availableMemory: 0,
      availableMemorySource: 'free-memory',
      usedMemory: 0,
      memoryUsagePercent: 0,
      cpuCoreCount: 1,
      loadAverage1m: 0
    },
    processMemoryMetric: 'rss',
    totalCpu: 0,
    totalMemory: orcaBytes,
    collectedAt
  }
}

export async function advanceFakeTime(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
