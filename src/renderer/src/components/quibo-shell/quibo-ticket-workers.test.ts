import { describe, expect, it } from 'vitest'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import type { QuiboSessionTab } from './QuiboAgentsView'
import type { QuiboComputerOption } from './quibo-shell-types'
import { agentOwner, type QuiboAgentWork } from './quibo-agent-owner'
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
  agent: true,
  waiting: false,
  ticketSlug,
  computerId: 'a',
  computerName: 'a',
  ownFolder: false,
  owner: 'org'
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
  },
  owner: 'org' as const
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
        cloudSessions: [cloud('c1', 'T-5'), cloud('c2', 'q-447'), cloud('c3', null)],
        cardTitles: []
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
    // With a second organisation on the computer, a T-n in a name could be either one's.
    expect(read(false)).toEqual({
      groups: [
        ['T-6', true, ['claim']],
        ['T-5', false, ['claim+engine', 'c1', 'c2']],
        ['T-9', false, ['gone']]
      ],
      withoutTicket: ['session:by-hand', 'session:other', 'cloud:a:c3']
    })
  })
  it('never shows one organisation another’s agent, nor a finished session', () => {
    const app = (remote: string | null, path: string | null = null) => ({
      id: 'app',
      name: 'app',
      branch: null,
      liveSessions: 0,
      repo: { remote, path }
    })
    const org = (
      name: string,
      projects: QuiboOrgSnapshot['projects'],
      tickets: QuiboOrgSnapshot['tickets']
    ) => {
      const base = snapshot(tickets, [])
      return { computerId: 'a', snapshot: { ...base, org: { ...base.org, name }, projects } }
    }
    const acme = org(
      'Acme',
      [app('github.com/acme/shop', '/work/shop'), app('github.com/acme/shared')],
      [
        ticket('00000001-aaaa', 1, 'Q-1: Export invoices', 'running'),
        ticket('00000002-aaaa', 2, 'Q-2: Search', 'open')
      ]
    )
    const globex = org(
      'Globex',
      [app('github.com/globex/site'), app('github.com/acme/shared')],
      [ticket('0000000b-bbbb', 1, 'G-1: New banner', 'running')]
    )
    const globexUnread = org('Globex', [], [])
    const work = (id: string, facts: Partial<QuiboAgentWork>): QuiboAgentWork => ({
      id,
      computerId: 'a',
      path: '/elsewhere',
      remoteUrl: null,
      ticketId: null,
      ticketSlug: null,
      ...facts
    })
    const works = {
      acmeEngine: work('1', { ticketSlug: 'ticket-1-00000001' }),
      acmeRepo: work('2', { remoteUrl: 'https://github.com/Acme/Shop' }),
      acmeFolder: work('3', { path: '/work/shop/packages/cart' }),
      acmeTicket: work('4', { ticketId: 'q-2' }),
      globexRepo: work('5', { remoteUrl: 'https://github.com/globex/site', ticketId: 'T-1' }),
      sharedForGlobex: work('6', {
        remoteUrl: 'https://github.com/acme/shared',
        ticketId: 'G-1'
      }),
      nobodysRepo: work('7', { remoteUrl: 'https://github.com/someone/notes' }),
      noFacts: work('8', { ticketId: 'T-1' })
    }
    const owners = (
      ours: typeof acme,
      others: (typeof acme)[],
      onlyOrg: string | null = null
    ): Record<string, string> =>
      Object.fromEntries(
        Object.entries(works).map(([name, entry]) => [
          name,
          agentOwner(entry, ours.snapshot.org.name, {
            ours: [ours],
            others,
            cardTitles: [],
            onlyOrgByComputer: new Map(onlyOrg ? [['a', onlyOrg]] : [])
          })
        ])
      )
    expect(owners(acme, [globex])).toEqual({
      acmeEngine: 'org',
      acmeRepo: 'org',
      acmeFolder: 'org',
      acmeTicket: 'org',
      globexRepo: 'other',
      sharedForGlobex: 'other',
      nobodysRepo: 'unknown',
      noFacts: 'unknown'
    })
    expect(owners(globex, [acme])).toEqual({
      acmeEngine: 'other',
      acmeRepo: 'other',
      acmeFolder: 'other',
      acmeTicket: 'other',
      globexRepo: 'org',
      sharedForGlobex: 'org',
      nobodysRepo: 'unknown',
      noFacts: 'unknown'
    })
    // An organisation that could not be read proves nothing.
    expect(owners(acme, [globexUnread])).toMatchObject({ globexRepo: 'unknown' })
    expect(owners(globexUnread, [])).toMatchObject({ acmeEngine: 'unknown', acmeRepo: 'unknown' })
    // The computer's only organisation has what nothing contradicts.
    expect(owners(acme, [], 'Acme')).toMatchObject({ noFacts: 'org', nobodysRepo: 'unknown' })

    const placed = (
      id: string,
      owner: 'org' | 'other' | 'unknown',
      status: 'open' | 'unknown' | 'merged' | 'closed'
    ) => {
      const entry = cloud(id, 'Q-7')
      return { ...entry, owner, session: { ...entry.session, status } }
    }
    const { groups, withoutTicket } = groupTicketWorkers({
      readings: [],
      sessions: [{ ...session('foreign', 'Q-7', 'ticket-1-0000000b'), owner: 'other' }],
      cloudSessions: [
        placed('merged', 'org', 'merged'),
        placed('closed', 'unknown', 'closed'),
        placed('elsewhere', 'other', 'open'),
        placed('open', 'org', 'open'),
        placed('unread', 'org', 'unknown'),
        placed('nobody', 'unknown', 'open')
      ],
      cardTitles: ['Q-7: Gift cards']
    })
    expect(groups.map(({ title, workers }) => [title, workers.map(({ key }) => key)])).toEqual([
      ['Q-7: Gift cards', ['cloud:a:open', 'cloud:a:unread']]
    ])
    expect(withoutTicket.map(({ key, ownerUnknown }) => [key, ownerUnknown])).toEqual([
      ['cloud:a:nobody', true]
    ])
  })
})
