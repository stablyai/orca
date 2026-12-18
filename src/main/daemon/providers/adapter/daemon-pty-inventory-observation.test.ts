import { expect, it } from 'vitest'
import { DaemonPtyInventoryObservation } from './daemon-pty-inventory-observation'

it('a late full listing cannot restore superseded input authority for targeted IDs', () => {
  const inventory = new DaemonPtyInventoryObservation(new Set(), new Map())
  const full = inventory.begin()
  const targeted = inventory.beginTargeted(new Set(['reused', 'gone']))
  inventory.commit(targeted, new Map([['reused', 'B']]))
  inventory.end(targeted)
  inventory.commit(
    full,
    new Map([
      ['reused', 'A'],
      ['gone', 'C'],
      ['unrelated', 'D']
    ])
  )
  inventory.end(full)

  expect(inventory.verifiedIncarnation('reused')).toBe('B')
  expect(inventory.verifiedIncarnation('gone')).toBeUndefined()
  expect(inventory.verifiedIncarnation('unrelated')).toBe('D')
})
