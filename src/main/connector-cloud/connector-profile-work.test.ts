import { describe, expect, it, vi } from 'vitest'
import { ConnectorProfileWork } from './connector-profile-work'

describe('profile connector work fence', () => {
  it('aborts a stalled retirement without admitting work or forgetting the unsettled outgoing work', async () => {
    vi.useFakeTimers()
    try {
      const work = new ConnectorProfileWork()
      const outgoing = Promise.withResolvers<void>()
      work.hold()
      const first = work
        .settle([outgoing.promise])
        .catch((error: unknown) => (error instanceof Error ? error.message : 'unknown failure'))
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await first).toBe('orca_profile_connector_settle_timeout')
      expect(work.paused).toBe(true)
      await expect(work.run(async () => 'new work')).rejects.toThrow(
        'connector_profile_switch_in_progress'
      )
      work.resume()
      work.hold()
      const next = work
        .settle([])
        .catch((error: unknown) => (error instanceof Error ? error.message : 'unknown failure'))
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await next).toBe('orca_profile_connector_settle_timeout')
      outgoing.resolve()
      await work.settle([])
      work.resume()
      expect(await work.run(async () => 'outgoing profile resumed')).toBe(
        'outgoing profile resumed'
      )
    } finally {
      vi.useRealTimers()
    }
  })
})
