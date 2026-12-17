import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalSessionOwnerUnverifiedError } from '../../protocol/daemon-errors'
import { resolveDaemonSessionOwnerForAttach } from './daemon-session-owner-attach-lookup'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('attach inventory rejection', () => {
  const port = (inventory: () => Promise<never>) => ({
    timeoutMs: 2_000,
    inventory,
    currentEpoch: () => 0,
    resolveInventory: (): { kind: 'unknown' } => ({ kind: 'unknown' })
  })

  it('rethrows the inventory error itself when it rejects before the cutoff', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const failure = new Error('inventory failed')
    const listing = Promise.withResolvers<never>()
    const pending = expect(
      resolveDaemonSessionOwnerForAttach(
        { sessionId: 'saved-pty' },
        port(() => listing.promise)
      )
    ).rejects.toBe(failure)
    await vi.advanceTimersByTimeAsync(1_999)
    listing.reject(failure)
    await pending
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports the cutoff instead of a rejection observed at the deadline', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const failure = new Error('inventory failed late')
    const pending = resolveDaemonSessionOwnerForAttach(
      { sessionId: 'saved-pty' },
      port(() => {
        now = 2_000
        return Promise.reject(failure)
      })
    )
    await expect(pending).rejects.toBeInstanceOf(TerminalSessionOwnerUnverifiedError)
    await expect(pending).rejects.not.toBe(failure)
  })
})
