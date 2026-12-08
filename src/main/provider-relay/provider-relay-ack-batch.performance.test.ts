// @orca-isolated-worker: it counts every fake timer, so async work another file in a shared worker leaves
// behind (and later schedules timers) makes the count flaky under load.
import { expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { ProviderRelayAckBatch, RELAY_ACK_CADENCE_MS } from './provider-relay-ack-batch'

it.each([100, 1_000])('bounds ack work and timers for %i relays', async (relays) => {
  vi.useFakeTimers()
  try {
    let requests = 0
    const entries: string[] = []
    const client = {
      getDaemonIdentity: () => ({ providerRelayAcks: true }),
      request: async (_type: string, { acks }: { acks: { relayId: string }[] }) => {
        requests++
        entries.push(...acks.map(({ relayId }) => relayId))
        return { results: acks.map(() => ({})) }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The batch reads only these two methods.
    const batch = new ProviderRelayAckBatch(client as unknown as DaemonClient)
    const ids = Array.from({ length: relays }, (_, index) => `relay-${index}`)
    const pending: Promise<unknown>[] = []
    for (const relayId of ids) {
      batch.schedule(() => pending.push(batch.ack({ relayId, seq: 1 })))
    }
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(RELAY_ACK_CADENCE_MS)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(25)
    await Promise.all(pending)
    expect(entries).toEqual(ids)
    expect(requests).toBe(1)
    expect(vi.getTimerCount()).toBe(0)

    const canceled = ids.map((relayId) => {
      const epoch = new AbortController()
      const result = batch.ack({ relayId, seq: 2 }, epoch.signal).catch(() => 'canceled')
      return { epoch, result }
    })
    expect(vi.getTimerCount()).toBe(1)
    canceled.forEach(({ epoch }) => epoch.abort())
    expect(await Promise.all(canceled.map(({ result }) => result))).toEqual(
      ids.map(() => 'canceled')
    )
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(entries).toEqual(ids)
    expect(requests).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})
