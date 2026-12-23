import { describe, expect, it } from 'vitest'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import type { QuiboSessionTab } from './QuiboAgentsView'
import type { QuiboComputerOption } from './quibo-shell-types'
import { groupTicketWorkers } from './quibo-ticket-workers'

const computer = (id: string): QuiboComputerOption => ({
  id,
  label: id,
  subtitle: '',
  target: { kind: 'local' },
  online: true,
  connection: 'connected',
  transport: 'local',
  isLocal: true,
  address: null
})
const AT = '2026-01-01T00:00:00.000Z'
const ticket = (id: string, number: number, title: string, status: string) => ({
  id,
  number,
  cardId: `T-${number}`,
  title,
  body: '',
  status,
  reason: null,
  workflowName: null,
  updatedAt: AT
})
const claim = (ticketId: string, cardId: string, status: string) => ({
  ticketId,
  cardId,
  ticketTitle: '',
  machineId: 'm1',
  machineName: 'Studio',
  role: null,
  claimedAt: AT,
  expiresAt: AT,
  status
})
const snapshot = (
  tickets: QuiboOrgSnapshot['tickets'],
  claims: QuiboOrgSnapshot['claims']
): QuiboOrgSnapshot => ({
  org: {
    id: 'acme',
    name: 'Acme',
    initials: 'AC',
    engineUrl: '',
    online: true,
    needsYouCount: 0,
    openTasksCount: 0,
    runningAgentsCount: 0,
    error: null
  },
  online: true,
  error: null,
  actorKind: 'person',
  notionConnected: false,
  notionDataSourceName: null,
  tickets,
  approvals: [],
  claims,
  machines: [],
  projects: [],
  syncedAt: AT
})
const session = (id: string, label: string, ticketSlug: string | null): QuiboSessionTab => ({
  id,
  label,
  subtitle: 'shop',
  active: false,
  live: true,
  waiting: false,
  ticketSlug,
  computerId: 'a',
  computerName: 'a'
})
const cloud = (id: string, ticketId: string | null) => ({
  computer: computer('a'),
  session: {
    id,
    ticket: ticketId,
    projectPath: '/work/shop',
    recordedAt: AT,
    status: 'open' as const,
    branch: null,
    prNumber: null
  }
})

describe('groupTicketWorkers', () => {
  it('lists every agent once, and never under another organisation’s T-n', () => {
    const readings = (onlyThisOrg: boolean) => [
      {
        computer: computer('a'),
        onlyThisOrg,
        snapshot: snapshot(
          [
            ticket('00000005-aaaa', 5, 'Q-447: Export invoices', 'running'),
            ticket('00000006-bbbb', 6, 'Retry payments', 'needs-owner')
          ],
          [claim('00000005-aaaa', 'T-5', 'running'), claim('00000006-bbbb', 'T-6', 'needs-owner')]
        )
      }
    ]
    const read = (onlyThisOrg: boolean) => {
      const { groups, withoutTicket } = groupTicketWorkers({
        readings: readings(onlyThisOrg),
        sessions: [
          session('engine', 'Export', 'ticket-5-00000005'),
          session('by-hand', 'Try T-6 again', null),
          session('other', 'Docs cleanup', null),
          session('gone', 'Old run', 'ticket-9-00000009')
        ],
        cloudSessions: [cloud('c1', 'T-5'), cloud('c2', 'q-447'), cloud('c3', null)]
      })
      return {
        groups: groups.map(({ id, waiting, workers }) => [
          id,
          waiting,
          workers.map(({ claim: held, session: open, cloud: remote }) =>
            [held && 'claim', open?.id, remote?.session.id].filter(Boolean).join('+')
          )
        ]),
        withoutTicket: withoutTicket.map(({ key }) => key)
      }
    }
    expect(read(true)).toEqual({
      groups: [
        ['T-6', true, ['claim', 'by-hand']],
        ['T-5', false, ['claim+engine', 'c1', 'c2']],
        ['T-9', false, ['gone']]
      ],
      withoutTicket: ['session:other', 'cloud:a:c3']
    })
    // With a second organisation on the computer, a bare T-n could be either one's.
    expect(read(false)).toEqual({
      groups: [
        ['T-6', true, ['claim']],
        ['T-5', false, ['claim+engine', 'c2']],
        ['T-9', false, ['gone']],
        ['T-5', false, ['c1']]
      ],
      withoutTicket: ['session:by-hand', 'session:other', 'cloud:a:c3']
    })
  })
})
