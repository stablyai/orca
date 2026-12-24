import { expect, it } from 'vitest'
import { matchCards } from './quibo-card-tickets'
import { waitsForLaunch } from './quibo-held-ticket'

const PAGE = '0a1b2c3d4e5f60718293a4b5c6d7e8f9'
const card = { id: '0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9', title: 'Export invoices' }
const facts = (sourceUrl: string) => ({
  sourceUrl,
  branch: null,
  prNumber: null,
  prUrl: null,
  prState: null,
  ciState: null,
  ciUrl: null,
  previewUrl: null,
  ciFirstPassed: null,
  reviewRounds: null,
  mergedAt: null,
  revertedBy: null,
  checkedAt: null
})

it('pairs a card with its own ticket, whatever the titles say', () => {
  const byId = { title: 'Renamed since', externalId: PAGE }
  const byLink = { title: 'Other', facts: facts(`https://www.notion.so/acme/Export-${PAGE}?v=1`) }
  const byTitle = { title: ' export INVOICES' }
  const otherPage = { title: 'Export invoices', externalId: PAGE.replace('0a', '0b') }
  const found = (...tickets: Parameters<typeof matchCards>[1]) =>
    matchCards([card], tickets).get(card.id)

  expect(found(byTitle, byLink, byId)).toEqual([byId])
  expect(found(byTitle, byLink)).toEqual([byLink])
  expect(found(byTitle, otherPage)).toEqual([byTitle])
  // Only a title to go by, twice: the caller must see both.
  expect(found(byTitle, { ...byTitle })).toHaveLength(2)
  expect(found(otherPage, { ...byTitle, internal: true })).toBeUndefined()
})

it('never offers Launch for a ticket someone else works on', () => {
  const waiting = { awaitingLaunch: true, status: 'open' }
  expect(waitsForLaunch(waiting)).toBe(true)
  for (const heldBy of ['herdr', 'outside', 'finished', 'a newer engine']) {
    expect(waitsForLaunch({ ...waiting, heldBy })).toBe(false)
  }
})
