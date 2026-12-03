import { expect, it } from 'vitest'
import {
  createBotItemMarkPruneTries,
  isBotItemMarkPruneUnverified
} from './bot-item-mark-host-calls'

it('asks once per list read and mark, and again once an ask is forgotten', () => {
  const tries = createBotItemMarkPruneTries()
  expect(tries.take('k', { seen: 2 }, 1)).toBe(true)
  expect(tries.take('k', { seen: 2 }, 1)).toBe(false)
  expect(tries.take('k', { seen: 3 }, 1)).toBe(true)
  expect(tries.take('k', { seen: 3 }, 2)).toBe(true)
  // The host couldn't check it: the same list read may ask again.
  tries.forget('k')
  expect(tries.take('k', { seen: 3 }, 2)).toBe(true)
})

it('reads an unchecked prune only from a host that says so', () => {
  expect(isBotItemMarkPruneUnverified({ marks: {}, pruneUnverified: true })).toBe(true)
  expect(isBotItemMarkPruneUnverified({ marks: {} })).toBe(false)
  expect(isBotItemMarkPruneUnverified({ pruneUnverified: 'yes' })).toBe(false)
  expect(isBotItemMarkPruneUnverified(undefined)).toBe(false)
})
