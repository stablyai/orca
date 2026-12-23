import { expect, it } from 'vitest'
import { engineTicketRow } from './engine-reader'

const FEATURE = [
  { name: 'spec', kind: 'agent' },
  { name: 'approve-spec', kind: 'person' },
  { name: 'implementation', kind: 'agent' },
  { name: 'verification', kind: 'agent', verdict: true },
  { name: 'review', kind: 'check' },
  { name: 'merge', kind: 'person' },
  { name: 'deploy', kind: 'person' }
]

type Ticket = Parameters<typeof engineTicketRow>[0]
const phase = (ticket: Pick<Ticket, 'status' | 'place' | 'facts'>) =>
  engineTicketRow({
    number: 1,
    title: 'T',
    body: '',
    workflowName: 'feature',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...ticket
  }).phase

it('moves a ticket through the phases of its workflow without going back', () => {
  const statuses = [
    'running',
    'needs-approval',
    'running',
    'running',
    'waiting',
    'needs-approval',
    'needs-approval'
  ]
  expect(
    statuses.map((status, index) => phase({ status, place: { index, steps: FEATURE } }))
  ).toEqual(['spec', 'spec', 'in-progress', 'review', 'review', 'review', 'review'])
})

it('keeps a ticket that stopped at a step in the phase of that step', () => {
  for (const status of ['needs-owner', 'stopping']) {
    expect(phase({ status, place: { index: 0, steps: FEATURE } })).toBe('spec')
    expect(phase({ status, place: { index: 3, steps: FEATURE } })).toBe('review')
  }
  // Waiting at an agent's step is waiting to start, not work.
  expect(phase({ status: 'waiting', place: { index: 2, steps: FEATURE } })).toBe('queued')
})

it('is done only once no pull request is left open', () => {
  const states = ['draft', 'open', 'merged', 'closed', null]
  expect(states.map((prState) => phase({ status: 'done', facts: { prState } }))).toEqual([
    'review',
    'review',
    'done',
    'done',
    'done'
  ])
  expect(phase({ status: 'cancelled', facts: { prState: 'open' } })).toBe('done')
})
