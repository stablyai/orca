import { describe, expect, it } from 'vitest'
import {
  recordEndpointLoss,
  splitEndpointLossesAtAttach,
  type EndpointLoss
} from './provider-sequence-reconciliation'

function losses(...entries: EndpointLoss[]): EndpointLoss[] {
  return entries.reduce<EndpointLoss[]>((pending, loss) => recordEndpointLoss(pending, loss), [])
}

describe('splitEndpointLossesAtAttach', () => {
  it('splits pending losses at the connection that answered the attach', () => {
    // Drops of older connections precede the snapshot; the answering connection's drop ended its stream.
    expect(
      splitEndpointLossesAtAttach(
        losses({ sequence: 15, connection: 1 }, { sequence: 25, connection: 2 }),
        2
      )
    ).toEqual({
      lastBeforeSnapshot: { sequence: 15, connection: 1 },
      afterSnapshot: [{ sequence: 25, connection: 2 }]
    })
    // Both drops happened before the attach was answered on a newer connection.
    expect(
      splitEndpointLossesAtAttach(
        losses({ sequence: 15, connection: 1 }, { sequence: 15, connection: 2 }),
        3
      )
    ).toEqual({ lastBeforeSnapshot: { sequence: 15, connection: 2 }, afterSnapshot: [] })
    // A live connection that refused input dropped no stream.
    expect(splitEndpointLossesAtAttach(losses({ sequence: 9 }), 4)).toEqual({
      lastBeforeSnapshot: undefined,
      afterSnapshot: []
    })
    // Without an answering connection every pending loss counts as before the snapshot.
    expect(
      splitEndpointLossesAtAttach(
        losses({ sequence: 15, connection: 1 }, { sequence: 25 }),
        undefined
      )
    ).toEqual({ lastBeforeSnapshot: { sequence: 25 }, afterSnapshot: [] })
  })

  it('keeps one loss per connection and bounds how many stay pending', () => {
    const big = Number.MAX_SAFE_INTEGER - 100
    const pending = losses(
      ...Array.from({ length: 20 }, (_, i) => ({
        sequence: big + i,
        connection: big + Math.floor(i / 2)
      }))
    )
    expect(pending).toHaveLength(8)
    expect(pending.at(-1)).toEqual({ sequence: big + 19, connection: big + 9 })
    expect(new Set(pending.map((loss) => loss.connection)).size).toBe(8)
  })
})
