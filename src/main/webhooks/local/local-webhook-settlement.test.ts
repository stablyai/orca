import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LedgerCall } from '../webhook-host-ledger'
import { LocalWebhookSettlement } from './local-webhook-settlement'

afterEach(() => vi.useRealTimers())

describe('LocalWebhookSettlement', () => {
  it("sends the ledger's outcomes again after a failed send, until one goes through", async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    let failures = 1
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the settlement reads only a ledger call's id, state and run.
    const ledger = [
      { callId: 'wc_1', state: 'refused' },
      { callId: 'wc_2', state: 'folded', runId: 'run-1' }
    ] as unknown as LedgerCall[]
    const settlement = new LocalWebhookSettlement(
      () => ({
        routes: {
          settled: async (callId) => {
            if (failures-- > 0) {
              throw new Error('write failed')
            }
            sent.push(callId)
          }
        },
        ledger: { calls: () => ledger }
      }),
      1000
    )
    settlement.settle('wc_1', { state: 'refused' })
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual(['wc_1', 'wc_2'])
    settlement.stop()
  })
})
