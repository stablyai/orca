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
  const STEP_BACK = 3_600_000
  const fresh = () => snapshotOf(2 * GB, T - STEP_BACK)
  // Taken before the step: stamped ahead of the clock once it goes back, and newer than the first.
  const delayed = () => snapshotOf(5 * GB, T + 10_000)

  function showFirstThenStepBack() {
    const hook = renderHook(() => useBadgeAndPanel())
    act(() => {
      acceptMemorySnapshot(snapshotOf(GB, T))
    })
    expect(hook.result.current).toEqual({ badge: '1.0 GB', panel: '1.0 GB' })
    vi.setSystemTime(T - STEP_BACK)
    return hook
  }

  it('delayed answer first, then the fresh one: the fresh lower stamp is shown, badge = panel', () => {
    const hook = showFirstThenStepBack()
    act(() => {
      acceptMemorySnapshot(delayed())
      acceptMemorySnapshot(fresh())
    })
    expect(hook.result.current).toEqual({ badge: '2.0 GB', panel: '2.0 GB' })
  })

  it('fresh one first, then the delayed answer: the delayed one cannot replace it, badge = panel', () => {
    const hook = showFirstThenStepBack()
    act(() => {
      acceptMemorySnapshot(fresh())
    })
    let delayedAccepted = true
    act(() => {
      delayedAccepted = acceptMemorySnapshot(delayed())
    })
    expect(delayedAccepted).toBe(false)
    expect(hook.result.current).toEqual({ badge: '2.0 GB', panel: '2.0 GB' })
  })
})
