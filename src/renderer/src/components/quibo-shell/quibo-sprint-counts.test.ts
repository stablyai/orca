import { expect, it } from 'vitest'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import { QuiboTicketFactsSchema } from '../../../../shared/quibo/ticket-facts-schema'
import { computeTabCounts } from '../task-page/split-list/task-split-list-model'
import { countSprintTasks } from './quibo-sprint-counts'
import { buildTaskItems } from './quibo-task-items'

const card = (status: string | null, bucket: NotionTask['bucket'], index: number): NotionTask => ({
  id: `page-${index}`,
  title: `Card ${index}`,
  url: '',
  status,
  bucket,
  assignees: [],
  priority: null,
  lastEditedTime: null
})
const ticket = (status: string, index: number): QuiboEngineTicket => ({
  id: `ticket-${index}`,
  number: index,
  cardId: `T-${index}`,
  title: `Ticket ${index}`,
  body: '',
  status,
  reason: null,
  workflowName: 'feature',
  updatedAt: '2026-01-01T00:00:00.000Z'
})

it('leaves cancelled work out of every row and agrees with the Open count of Tasks', () => {
  const cards = [
    card('In progress', 'in_progress', 1),
    card('In review', 'in_progress', 2),
    card('Backlog', null, 3),
    card(null, null, 4),
    card('Done', 'done', 5),
    // Notion keeps a cancelled status inside its Complete group.
    card('Cancelled', 'done', 6),
    card("Won't do", 'done', 7)
  ]
  const tickets = [
    'open',
    'waiting',
    'running',
    'stopping',
    'needs-approval',
    'needs-owner',
    'done',
    'cancelled'
  ].map(ticket)
  const items = buildTaskItems(cards, tickets)

  expect(countSprintTasks(items)).toEqual({
    inProgress: 3,
    review: 3,
    notStarted: 4,
    done: 2,
    open: 10,
    total: 12,
    fromNotion: true,
    fromEngine: true
  })
  expect(computeTabCounts(items).open).toBe(10)
  expect(
    countSprintTasks(buildTaskItems([], ['cancelled', 'cancelled'].map(ticket)))
  ).toMatchObject({ open: 0, total: 0, done: 0 })
})

it('counts a finished ticket as in review until its pull request is merged or closed', () => {
  const finished = (['draft', 'open', 'merged', 'closed'] as const).map((prState, index) => ({
    ...ticket('done', index),
    facts: QuiboTicketFactsSchema.parse({ prState })
  }))

  expect(countSprintTasks(buildTaskItems([], finished))).toMatchObject({ review: 2, done: 2 })
})
