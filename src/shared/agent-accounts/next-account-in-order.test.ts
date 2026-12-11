import { expect, it } from 'vitest'
import { accountsAfterInOrder, hasAccountAfter } from './next-account-in-order'

it('answers whether an account follows the current one exactly as the ordered list does', () => {
  const rosters = [[], ['a'], ['b'], ['a', 'b'], ['b', 'a'], ['a', 'a'], ['a', 'b', 'a']]
  for (const ids of rosters) {
    const roster = ids.map((id) => ({ id }))
    for (const current of [null, undefined, '', 'a', 'c']) {
      expect(hasAccountAfter(roster, current)).toBe(
        accountsAfterInOrder(roster, current).length > 0
      )
    }
  }
})
