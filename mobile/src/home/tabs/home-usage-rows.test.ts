import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../accounts/accounts-snapshot'
import type { HomeUsageCard } from './home-usage-cards'
import {
  filterUsageCards,
  hasNoUsage,
  selectVisibleUsageCards,
  sortUsageCards,
  splitUsageCards,
  usageWindowCell
} from './home-usage-rows'

function windowOf(usedPercent: number | null) {
  return usedPercent == null
    ? null
    : { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null }
}

function card(
  email: string,
  session: number | null,
  weekly: number | null,
  extra: Partial<HomeUsageCard> = {}
): HomeUsageCard {
  const limits: ProviderRateLimits | null =
    session == null && weekly == null
      ? null
      : {
          provider: 'claude',
          session: windowOf(session),
          weekly: windowOf(weekly),
          updatedAt: 1,
          error: null,
          status: 'ok'
        }
  return {
    accountId: email,
    email,
    subtitle: null,
    active: false,
    limits,
    fetching: false,
    metered: true,
    ...extra
  }
}

const labelOf = (entry: HomeUsageCard) => entry.displayName ?? entry.email ?? 'System default'
const emails = (cards: readonly HomeUsageCard[]) => cards.map((entry) => entry.email)

describe('selectVisibleUsageCards', () => {
  it('shows every login, active first, with no Show all at three or fewer', () => {
    const cards = [
      card('a@example.com', 10, 20),
      card('b@example.com', 50, 5, { active: true }),
      card('c@example.com', 90, 40)
    ]
    expect(selectVisibleUsageCards(cards, labelOf)).toEqual({
      visible: [cards[1], cards[2], cards[0]],
      hasMore: false
    })
    expect(selectVisibleUsageCards(cards.slice(0, 1), labelOf).hasMore).toBe(false)
  })

  it('past three keeps the active login and the busiest by 5h, then offers Show all', () => {
    const cards = [
      card('quiet@example.com', 2, 99),
      card('team-3@example.com', 97, 64),
      card('alex@example.com', 5, 10, { active: true }),
      card('idle@example.com', null, null),
      card('ops@example.com', 86, 71),
      card('team-9@example.com', 53, 27)
    ]
    const { visible, hasMore } = selectVisibleUsageCards(cards, labelOf)
    expect(emails(visible)).toEqual(['alex@example.com', 'team-3@example.com', 'ops@example.com'])
    expect(hasMore).toBe(true)
  })

  it('ranks a login with only a 7d reading after any 5h reading', () => {
    const cards = [
      card('weekly-only@example.com', null, 95),
      card('a@example.com', 1, 1),
      card('b@example.com', 2, 2),
      card('c@example.com', 3, 3)
    ]
    expect(emails(selectVisibleUsageCards(cards, labelOf).visible)).toEqual([
      'c@example.com',
      'b@example.com',
      'a@example.com'
    ])
  })
})

describe('sortUsageCards', () => {
  const cards = [
    card('zed@example.com', 40, 10),
    card('amy@example.com', 40, 80),
    card('mo@example.com', 90, 5),
    card('idle@example.com', null, null),
    card('active@example.com', 1, 1, { active: true })
  ]

  it('sorts by 5h, ties on 7d, without usage last, active pinned', () => {
    expect(emails(sortUsageCards(cards, '5h', labelOf))).toEqual([
      'active@example.com',
      'mo@example.com',
      'amy@example.com',
      'zed@example.com',
      'idle@example.com'
    ])
  })

  it('sorts by 7d', () => {
    expect(emails(sortUsageCards(cards, '7d', labelOf))).toEqual([
      'active@example.com',
      'amy@example.com',
      'zed@example.com',
      'mo@example.com',
      'idle@example.com'
    ])
  })

  it('sorts by the shown name, case-insensitively', () => {
    const named = [...cards, card('b@example.com', 5, 5, { displayName: 'Bea' })]
    expect(sortUsageCards(named, 'name', labelOf).map(labelOf)).toEqual([
      'active@example.com',
      'amy@example.com',
      'Bea',
      'idle@example.com',
      'mo@example.com',
      'zed@example.com'
    ])
  })

  it('does not reorder its input', () => {
    const input = [...cards]
    sortUsageCards(input, '7d', labelOf)
    expect(input).toEqual(cards)
  })
})

describe('usageWindowCell', () => {
  it('reads each window on its own; a window without a reading is a dash', () => {
    const entry = card('research@example.org', null, 12)
    expect(usageWindowCell(entry, 'session')).toEqual({ kind: 'missing' })
    expect(usageWindowCell(entry, 'weekly')).toEqual({ kind: 'value', usedPercent: 12 })
    expect(hasNoUsage(entry)).toBe(false)
  })

  it('shows a spinner, not a dash, while the first read is out', () => {
    const entry = card('new@example.com', null, null, { fetching: true })
    expect(usageWindowCell(entry, 'session')).toEqual({ kind: 'loading' })
    expect(hasNoUsage(entry)).toBe(false)
  })

  it('treats an unmetered System default as having no usage', () => {
    const entry = card('ignored', 30, 30, { email: null, metered: false, active: true })
    expect(usageWindowCell(entry, 'session')).toEqual({ kind: 'missing' })
    expect(hasNoUsage(entry)).toBe(true)
  })
})

describe('filterUsageCards and splitUsageCards', () => {
  const cards = [
    card('team-3@example.com', 50, 50),
    card('alex@example.com', null, null, { displayName: 'Work' }),
    card('team-9@example.com', 10, 10)
  ]

  it('matches the shown name or email, ignoring case and surrounding space', () => {
    expect(emails(filterUsageCards(cards, '  TEAM ', labelOf))).toEqual([
      'team-3@example.com',
      'team-9@example.com'
    ])
    expect(emails(filterUsageCards(cards, 'work', labelOf))).toEqual(['alex@example.com'])
    expect(emails(filterUsageCards(cards, 'alex@', labelOf))).toEqual(['alex@example.com'])
    expect(filterUsageCards(cards, '', labelOf)).toEqual(cards)
  })

  it('puts accounts without any reading under No usage, keeping order', () => {
    expect(splitUsageCards(cards)).toEqual({ inUse: [cards[0], cards[2]], noUsage: [cards[1]] })
  })
})
