import { describe, expect, it } from 'vitest'
import { ticketForPullRequest } from './quibo-pull-request-ticket'
import type { QuiboSourcedTicket } from './quibo-work-items'

const ticket = (number: number, title: string, prUrl: string | null = null): QuiboSourcedTicket =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the match reads only these fields
  ({
    key: `studio:${number}`,
    id: `00000${number}-0000-4000-8000-000000000000`,
    number,
    cardId: `T-${number}`,
    title,
    facts: { prUrl }
  }) as QuiboSourcedTicket

const url = 'https://github.com/acme/shop/pull/12'
const pr = (title: string, branchName: string) => ({ url, title, branchName })

describe('ticketForPullRequest', () => {
  const tickets = [
    ticket(101, 'Q-7: Checkout keeps the cart'),
    ticket(102, 'Retry failed payments', url),
    ticket(103, 'Q-70: Search by order')
  ]

  it.each([
    ['its own address wins over the title', pr('Q-7: Checkout', 'main'), 'T-102'],
    [
      'the branch of an agent',
      { ...pr('Fix', 'quibo/ticket-103-00000103'), url: `${url}3` },
      'T-103'
    ],
    ['the card in the title', { ...pr('Q-7: Checkout', 'x'), url: `${url}3` }, 'T-101'],
    ['the card in the branch', { ...pr('Search', 'lead/q-70-search'), url: `${url}3` }, 'T-103'],
    ['a longer number is another card', { ...pr('Q-700: Other', 'x'), url: `${url}3` }, undefined],
    ['nothing that names a ticket', { ...pr('Fix 101 typos', 'main'), url: `${url}3` }, undefined]
  ])('uses %s', (_, pullRequest, cardId) => {
    expect(ticketForPullRequest(pullRequest, tickets)?.cardId).toBe(cardId)
  })

  it('links nothing when two tickets fit', () => {
    const twins = [ticket(101, 'Q-7: One'), ticket(104, 'Q-7: Two')]
    expect(ticketForPullRequest(pr('Q-7: One', 'x'), twins)).toBeNull()
  })
})
