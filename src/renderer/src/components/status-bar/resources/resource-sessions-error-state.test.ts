import { describe, expect, it } from 'vitest'
import { getResourceSessionsErrorState } from './resource-sessions-error-state'

describe('getResourceSessionsErrorState', () => {
  it('keeps an explicit unavailable memory response out of daemon-unreachable', () => {
    expect(
      getResourceSessionsErrorState({
        sessionsError: true,
        memorySnapshotError: 'memory_snapshot_unavailable',
        snapshot: null
      })
    ).toEqual({ daemonUnreachable: false, sessionsOnlyError: true })
  })

  it('treats a sessions failure before any snapshot or after a memory IPC rejection as daemon-unreachable', () => {
    for (const memorySnapshotError of [null, 'Error: ipc failed']) {
      expect(
        getResourceSessionsErrorState({ sessionsError: true, memorySnapshotError, snapshot: null })
          .daemonUnreachable
      ).toBe(true)
    }
  })
})
