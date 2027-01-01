import { expect, it, vi } from 'vitest'
import type { ConnectorAck } from '#shared/connectors/connector-cloud-contract'
import { ConnectorDeliveryAcks } from './connector-delivery-acks'
import { fakeMachine, fakeSeam } from './fake-connector-seam.test-fixture'

const send = (deliveryId: string, externalId: string) => ({
  kind: 'send',
  deliveryId,
  expiresAt: 1_900_000_000_000,
  conversation: { source: 'slack', externalId },
  text: 'Check the build',
  asker: {
    userId: 'U1',
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' },
    text: 'Check the build',
    context: [],
    messageRef: `slack:${externalId}:1800000000.000200`
  }
})

// Confirmed too early, a message is answered by neither computer; taken twice, by both.
it.each(['here', 'gone'] as const)(
  'confirms nothing for a bot that is being moved until that is decided (%s)',
  async (where) => {
    const fake = fakeSeam()
    const sent: ConnectorAck[] = []
    const decided = Promise.withResolvers<'here' | 'gone'>()
    let isMoving = true
    const waits = 'T1:C1:1800000000.000100:U0BOT'
    const acks = new ConnectorDeliveryAcks({
      seam: fake.seam,
      host: {},
      machine: {
        ...fakeMachine(() => fake),
        botDecided: (raw) =>
          isMoving && JSON.stringify(raw).includes(waits) ? decided.promise : undefined
      },
      send: async (batch) => {
        sent.push(...batch)
        return null
      },
      helloRev: () => 1,
      random: () => 0.5,
      signal: new AbortController().signal
    })
    const batch = [send('d1', waits), send('d2', 'T1:C2:1800000000.000900:U0TWO')]
    const ids = () => fake.calls.send.mock.calls.map(([, , id]) => id)
    acks.deliverAll(batch, () => 60_000, null)
    // The cloud hands out again what is not confirmed.
    acks.deliverAll(batch, () => 60_000, null)
    await vi.waitFor(() => expect(sent.some(({ step }) => step === 'done')).toBe(true))
    expect([ids(), sent.filter(({ deliveryId }) => deliveryId === 'd1')]).toEqual([['d2'], []])
    isMoving = false
    decided.resolve(where)
    // Everything that follows the decision at once has run.
    await new Promise((resolve) => setImmediate(resolve))
    await vi.waitFor(() => expect(acks.settled).toBe(true))
    expect(ids()).toEqual(where === 'here' ? ['d2', 'd1'] : ['d2'])
    expect(sent.some(({ deliveryId }) => deliveryId === 'd1')).toBe(where === 'here')
    acks.stop()
  }
)
