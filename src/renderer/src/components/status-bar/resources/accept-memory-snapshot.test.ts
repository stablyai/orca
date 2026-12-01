import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '../../../store/index'
import { acceptMemorySnapshot } from './accept-memory-snapshot'
import { snapshotOf } from './status-bar-orca-memory-fake-api'

afterEach(() => {
  useAppStore.setState({ memorySnapshot: null, memorySnapshotError: null })
})

describe('acceptMemorySnapshot', () => {
  it('never rolls the shown snapshot back to an older one', () => {
    const newer = snapshotOf(2, 2_000)
    expect(acceptMemorySnapshot(newer)).toBe(true)
    expect(acceptMemorySnapshot(snapshotOf(1, 1_000), { memorySnapshotError: null })).toBe(false)
    // An equal time is the same sweep answered again: no rewrite.
    expect(acceptMemorySnapshot(snapshotOf(2, 2_000))).toBe(false)
    expect(useAppStore.getState().memorySnapshot).toBe(newer)
  })

  it('writes the panel’s error reset in the same update either way', () => {
    useAppStore.setState({ memorySnapshotError: 'boom' })
    acceptMemorySnapshot(snapshotOf(1, 1_000), { memorySnapshotError: null })
    expect(useAppStore.getState().memorySnapshotError).toBeNull()
  })
})
