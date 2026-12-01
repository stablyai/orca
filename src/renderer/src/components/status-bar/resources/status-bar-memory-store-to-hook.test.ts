// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../../store/index'
import { acceptMemorySnapshot } from './accept-memory-snapshot'
import { orcaMemorySampleOf, orcaOwnerMemory } from './popover/resource-owner-split'
import { formatMemoryCompact } from './popover/resource-usage-metrics'
import { useStatusBarOrcaMemory } from './use-status-bar-orca-memory'
import { installFakeSnapshotApi, snapshotOf } from './status-bar-orca-memory-fake-api'

const GB = 1024 * 1024 * 1024
const T = Date.UTC(2026, 10, 30, 12)

/** The badge as the controller wires it, beside the value the panel's Orca row renders. */
function useBadgeAndPanel() {
  const snapshot = useAppStore((s) => s.memorySnapshot)
  const badge = useStatusBarOrcaMemory({
    enabled: true,
    sample: snapshot ? orcaMemorySampleOf(snapshot) : null,
    onSnapshot: acceptMemorySnapshot
  })
  return {
    badge: badge.label,
    panel: snapshot ? formatMemoryCompact(orcaOwnerMemory(snapshot)) : null
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T)
  installFakeSnapshotApi(() => new Promise(() => {}))
})

afterEach(() => {
  act(() => {
    useAppStore.setState({ memorySnapshot: null, memorySnapshotError: null })
  })
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('store to status bar across a wall clock step back (C1-05)', () => {
  it('a valid reading with a lower timestamp is accepted and shown, matching the panel', () => {
    const hook = renderHook(() => useBadgeAndPanel())
    act(() => {
      acceptMemorySnapshot(snapshotOf(GB, T))
    })
    expect(hook.result.current).toEqual({ badge: '1.0 GB', panel: '1.0 GB' })

    // The wall clock goes back an hour: the shown reading is now stamped in the future.
    vi.setSystemTime(T - 3_600_000)
    // A delayed answer from before the step is still refused.
    let delayedAccepted = true
    act(() => {
      delayedAccepted = acceptMemorySnapshot(snapshotOf(5 * GB, T - 10_000))
    })
    expect(delayedAccepted).toBe(false)
    // A fresh sweep after the step carries a lower stamp; it must replace the future one.
    act(() => {
      acceptMemorySnapshot(snapshotOf(2 * GB, T - 3_600_000))
    })
    expect(hook.result.current).toEqual({ badge: '2.0 GB', panel: '2.0 GB' })
  })
})
