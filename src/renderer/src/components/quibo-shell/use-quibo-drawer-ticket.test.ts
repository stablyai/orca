import { expect, it } from 'vitest'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboSourcedTicket } from './quibo-work-items'
import { drawerApprovals, findDrawerTicket } from './use-quibo-drawer-ticket'

const ticket = (computerId: string, id: string, orgName: string): QuiboSourcedTicket => ({
  key: `${computerId}:${id}`,
  id,
  number: 1,
  cardId: id,
  title: 'Export invoices',
  body: '',
  status: 'open',
  reason: null,
  workflowName: null,
  updatedAt: '',
  source: { computerId, computerName: computerId, target: { kind: 'local' }, orgName }
})
const items = (...tickets: QuiboSourcedTicket[]) => ({
  tickets,
  needsHumanTickets: [],
  approvals: [],
  gateTickets: []
})
const task: NotionTask = {
  id: 'card',
  title: 'export invoices ',
  url: '',
  status: null,
  bucket: 'todo',
  assignees: [],
  priority: null,
  lastEditedTime: ''
}
const card = { kind: 'notion' as const, task, boardName: 'Board' }

it('acts only on the one ticket a row can mean', () => {
  const studio = ticket('studio', 't1', 'Acme')
  const other = ticket('builder', 't1', 'Umbrella')
  const opened = { kind: 'engine' as const, key: 'studio:t1', id: 't1' }
  expect(findDrawerTicket(items(other, studio), opened, 'Acme')).toBe(studio)
  // Another computer's t1 is another ticket.
  expect(findDrawerTicket(items(other), opened, 'Acme')).toBeNull()

  expect(findDrawerTicket(items(studio), card, 'Acme')).toBe(studio)
  expect(findDrawerTicket(items(studio), card, 'Umbrella')).toBeNull()
  const twin = ticket('studio', 't2', 'Acme')
  expect(findDrawerTicket(items(studio, twin), card, 'Acme')).toMatchObject({ source: null })
  // An internal ticket never has a card.
  const internal = { ...twin, internal: true }
  expect(findDrawerTicket(items(internal), card, 'Acme')).toBeNull()
  expect(findDrawerTicket(items(internal, studio), card, 'Acme')).toBe(studio)
})

it('cannot approve from a card that may mean another ticket', () => {
  const studio = ticket('studio', 't1', 'Acme')
  const approval = {
    key: 'studio:a1',
    id: 'a1',
    ticketId: 't1',
    cardId: 't1',
    ticketTitle: studio.title,
    kind: 'gate',
    summary: '',
    createdAt: '',
    status: 'pending',
    canDecide: true,
    source: studio.source,
    ticket: null
  }
  const one = { ...items(studio), approvals: [approval] }
  expect(drawerApprovals(one, findDrawerTicket(one, card, 'Acme'))).toEqual([approval])
  const two = { ...items(studio, ticket('studio', 't2', 'Acme')), approvals: [approval] }
  expect(drawerApprovals(two, findDrawerTicket(two, card, 'Acme'))).toMatchObject([
    { id: 'a1', source: null }
  ])
})
