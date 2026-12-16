import { expect, it } from 'vitest'
import { admitOutcomeFormat1 } from './journal-outcome-format-1'

// A Slack message a connector delivered, as the journal saves it with its asker's tag.
const delivered = (asker: Record<string, unknown>) => ({
  itemId: 'item-1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'look into it' }],
    origin: 'connector',
    asker: {
      source: 'slack',
      userId: 'U-mate',
      role: 'member',
      place: { kind: 'public_channel', id: 'C1' },
      ...asker
    }
  }
})

const admit = (item: unknown) =>
  admitOutcomeFormat1({
    field: 'items',
    key: JSON.stringify('item-1'),
    json: JSON.stringify(item),
    deleted: false
  })

it('reads back a connector asker saved before and after it carried a linked account', () => {
  const old = delivered({})
  const linked = delivered({ viaAccount: 'usr_mate' })

  expect(admit(old)).toEqual({ entryKey: 'item-1', kept: old })
  expect(admit(linked)).toEqual({ entryKey: 'item-1', kept: linked })
  // A field this build does not declare is a newer writer's, never this one's to keep.
  expect(admit(delivered({ notYetDeclared: 'x' }))).toBe('unknown')
})
