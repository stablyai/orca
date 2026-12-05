// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { useAppStore } from '../../../store/index'
import { useResourceMemorySnapshot } from './use-resource-memory-snapshot'

function makeSnapshot(): MemorySnapshot {
  return {
    app: {
      cpu: 1,
      memory: 100 * 1024 ** 2,
      main: { cpu: 1, memory: 100 * 1024 ** 2 },
      renderer: { cpu: 0, memory: 0 },
      other: { cpu: 0, memory: 0 },
      history: []
    },
    worktrees: [],
    unattributedTerminalCount: 0,
    host: {
      totalMemory: 16 * 1024 ** 3,
      freeMemory: 4 * 1024 ** 3,
      availableMemory: 8 * 1024 ** 3,
      availableMemorySource: 'free-memory',
      usedMemory: 8 * 1024 ** 3,
      memoryUsagePercent: 50,
      cpuCoreCount: 8,
      loadAverage1m: 1
    },
    processMemoryMetric: 'footprint',
    totalCpu: 1,
    totalMemory: 100 * 1024 ** 2,
    collectedAt: 1
  }
}

let getSnapshotMock: ReturnType<typeof vi.fn<() => Promise<MemorySnapshot | null>>>

beforeEach(() => {
  vi.useFakeTimers()
  getSnapshotMock = vi.fn<() => Promise<MemorySnapshot | null>>()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      memory: {
        getSnapshot: getSnapshotMock
      }
    }
  })
  useAppStore.setState({ memorySnapshot: null, memorySnapshotError: null })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState({ memorySnapshot: null, memorySnapshotError: null })
})

it('marks memory unavailable when getSnapshot returns null and recovers on the next poll', async () => {
  const initialSnapshot = makeSnapshot()
  useAppStore.setState({ memorySnapshot: initialSnapshot, memorySnapshotError: null })
  getSnapshotMock.mockResolvedValueOnce(null).mockResolvedValueOnce(initialSnapshot)

  renderHook(() => useResourceMemorySnapshot(true))

  await act(async () => {
    await Promise.resolve()
  })

  expect(useAppStore.getState().memorySnapshot).toBeNull()
  expect(useAppStore.getState().memorySnapshotError).toBe('memory_snapshot_unavailable')

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000)
  })

  expect(useAppStore.getState().memorySnapshot).toEqual(initialSnapshot)
  expect(useAppStore.getState().memorySnapshotError).toBeNull()
})

it('clears a stale snapshot and marks unavailable when getSnapshot rejects', async () => {
  useAppStore.setState({ memorySnapshot: makeSnapshot(), memorySnapshotError: null })
  getSnapshotMock.mockRejectedValueOnce(new Error('host sweep failed'))

  renderHook(() => useResourceMemorySnapshot(true))

  await act(async () => {
    await Promise.resolve()
  })

  expect(useAppStore.getState().memorySnapshot).toBeNull()
  expect(useAppStore.getState().memorySnapshotError).toContain('host sweep failed')
})
