import { describe, expect, it } from 'vitest'
import type { QuiboSessionTab } from './QuiboAgentsView'
import { findStandingSessions, type QuiboNamedTab } from './quibo-standing-sessions'

const session = (overrides: Partial<QuiboSessionTab> = {}): QuiboSessionTab => ({
  id: 'robots',
  label: 'robots',
  subtitle: 'robots',
  active: false,
  live: true,
  agent: true,
  waiting: false,
  ticketSlug: null,
  ownFolder: true,
  owner: 'org',
  computerId: 'local',
  computerName: 'Studio',
  ...overrides
})
const tab = (overrides: Partial<QuiboNamedTab> = {}): QuiboNamedTab => ({
  id: 'tab-1',
  name: 'acme-robotics-lead',
  live: true,
  createdAt: 1,
  ...overrides
})
const found = (sessions: QuiboSessionTab[], tabs: QuiboNamedTab[], orgName = 'Acmé Robotics') =>
  findStandingSessions(orgName, sessions, () => tabs).map(({ role, tabId }) => `${role} ${tabId}`)

describe('findStandingSessions', () => {
  it('lists each role once per workspace, in the newest running tab with its name', () => {
    expect(
      found(
        [session()],
        [
          tab({ id: 'security', name: 'Acme-Robotics-Security' }),
          tab({ id: 'old' }),
          tab({ id: 'new', createdAt: 3 }),
          tab({ id: 'exited', createdAt: 4, live: false })
        ]
      )
    ).toEqual(['lead new', 'security security'])
  })

  it.each([
    ['another organisation’s session', { owner: 'other' as const }],
    ['a session whose organisation is unknown', { owner: 'unknown' as const }],
    ['an engine ticket’s worker', { ticketSlug: 'ticket-101-00000101' }],
    ['a workspace named after a source card', { label: 'Q-210: Search index' }],
    ['a workspace made for one task', { ownFolder: false }]
  ])('never takes %s, whatever its tab is named', (_, overrides) => {
    expect(found([session(overrides)], [tab()])).toEqual([])
  })

  it('needs the organisation’s own name in the tab, and nothing after the role', () => {
    expect(
      found(
        [session()],
        [null, 'lead', 'globex-lead', 'my-acme-robotics-lead', 'acme-robotics-lead ops'].map(
          (name) => tab({ name })
        )
      )
    ).toEqual([])
    expect(found([session()], [tab({ name: '-lead' })], '東京')).toEqual([])
  })

  it('keeps a standing agent whose terminal was continued in chat', () => {
    expect(
      findStandingSessions('Acme Robotics', [session({ live: false })], () => [
        tab({ id: 'lead-chat', chat: true })
      ]).map(({ role, tabId, chat }) => ({ role, tabId, chat }))
    ).toEqual([{ role: 'lead', tabId: 'lead-chat', chat: true }])
  })

  it('still needs the tab itself to be there', () => {
    expect(found([session({ live: false })], [tab({ live: false })])).toEqual([])
  })
})
