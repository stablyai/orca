import { expect, it } from 'vitest'
import type { AccountTiers } from '../settings/provider-account-tiers'
import {
  accountOrderAfterTierDrop,
  accountTierRank,
  isAccountInReserve,
  withShownAccountTiers
} from './account-tier-order'

const tier = (id: string, reserve = false) => ({ id, name: id, reserve })

it('keeps an account in the tier that shows it by default when the tiers are edited', () => {
  const config: AccountTiers = {
    tiers: [tier('primary'), tier('backup')],
    accountTier: { b: 'backup' }
  }
  const shown = withShownAccountTiers(config, ['a', 'b'])
  expect(shown.accountTier).toEqual({ a: 'primary', b: 'backup' })
  // Primary turned into the reserve, then moved below Backup: `a` stays in it.
  const reserve = { ...shown, tiers: [tier('primary', true), tier('backup')] }
  expect(isAccountInReserve(reserve, 'a')).toBe(true)
  const moved = { ...shown, tiers: [tier('backup'), tier('primary')] }
  expect(accountTierRank(moved, 'a')).toBe(1)
  // With every tier a reserve no tier shows `a`, and it stays unassigned.
  const allReserve: AccountTiers = { tiers: [tier('reserve', true)], accountTier: {} }
  expect(withShownAccountTiers(allReserve, ['a']).accountTier).toEqual({})
})

it('places a dropped account by the order the tiers show, whatever the saved order', () => {
  const config: AccountTiers = {
    tiers: [tier('primary'), tier('backup')],
    accountTier: { a: 'primary', c: 'primary', b: 'backup', d: 'backup' }
  }
  // Both saved orders show a, c, b, d: dropping b on c puts it before c.
  const saved = ['a', 'b', 'c', 'd']
  expect(accountOrderAfterTierDrop(config, saved, 'b', 'c')).toEqual(['a', 'b', 'c', 'd'])
  const grouped = ['a', 'c', 'b', 'd']
  expect(accountOrderAfterTierDrop(config, grouped, 'b', 'c')).toEqual(['a', 'b', 'c', 'd'])
  expect(accountOrderAfterTierDrop(config, saved, 'a', 'd')).toEqual(['c', 'b', 'd', 'a'])
  expect(accountOrderAfterTierDrop(config, saved, 'a', 'a')).toBeUndefined()
})
