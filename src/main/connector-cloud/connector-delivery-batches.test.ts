import { describe, expect, it } from 'vitest'
import { connectorDeliveryUnits } from './connector-delivery-batches'

const conversation = { source: 'slack', externalId: 'T1:C1:1800000000.000100:U0BOT' }
const send = (deliveryId: string, seq: number, extra: Record<string, unknown> = {}) => ({
  kind: 'send',
  deliveryId,
  seq,
  expiresAt: 1_900_000_000_000,
  conversation,
  text: 'look again',
  ...extra
})

describe('connectorDeliveryUnits', () => {
  // A resume's not_failed check guards only a turn it leads alone; joined to another send's turn,
  // or leading one others joined, its continue could run unchecked.
  it('never batches a resume with other sends', () => {
    const units = connectorDeliveryUnits(
      [send('a', 1), send('r', 2, { resume: { turnId: 1_800_000_001_000 } }), send('b', 3)],
      () => false
    )
    expect(
      units.map((unit) =>
        'batch' in unit
          ? unit.batch.map((delivery) => delivery.deliveryId)
          : typeof unit.raw === 'object' && unit.raw !== null && 'deliveryId' in unit.raw
            ? unit.raw.deliveryId
            : null
      )
    ).toEqual([['a'], 'r', ['b']])
  })

  // Joined to a turn, `!new` would be read as chat, or its followers told as answered with it.
  it('runs `!new` in a direct message alone, and the message after it as its own turn', () => {
    const asker = (text: string, kind = 'direct_message') => ({
      text,
      asker: { userId: 'U1', role: 'owner', place: { kind, id: 'D1' }, text, context: [] }
    })
    const shape = (kind: string, command = ' !NEW ') =>
      connectorDeliveryUnits(
        [
          send('a', 1, asker('hello', kind)),
          send('n', 2, asker(command, kind)),
          send('b', 3, asker('fix the login', kind))
        ],
        () => false
      ).map((unit) => ('batch' in unit ? unit.batch.length : 'alone'))
    expect(shape('direct_message')).toEqual([1, 'alone', 1])
    expect(shape('channel')).toEqual([3])
    expect(shape('channel', '!compact')).toEqual([1, 'alone', 1])
  })
})
