import { defineFixture } from '../../component-fixtures/component-fixture'
import { FIXTURE_PARSED } from '../quibo-insights/insights-fixture-data'
import { TicketPage, type TicketPageData } from './TicketPage'

const BASE = 1_760_000_000_000

const TICKET: TicketPageData = {
  id: 'Q-322',
  title: 'Fix auth token refresh',
  status: 'In progress',
  description: 'Refresh expired tokens before the session starts so agents stop failing on 401.',
  sessionIds: ['sess-fix-auth'],
  timeline: [
    { id: 't1', atMs: BASE, label: 'Ticket moved to Ready' },
    { id: 't2', atMs: BASE + 60_000, label: 'Agent session sess-fix-auth started' },
    { id: 't3', atMs: BASE + 3_600_000, label: 'Pull request opened' }
  ]
}

export const overview = defineFixture({
  width: 820,
  render: () => <TicketPage ticket={TICKET} traces={FIXTURE_PARSED.traces} />
})

export const timeline = defineFixture({
  width: 820,
  render: () => <TicketPage ticket={TICKET} traces={FIXTURE_PARSED.traces} initialTab="timeline" />
})

export const trace = defineFixture({
  width: 820,
  render: () => <TicketPage ticket={TICKET} traces={FIXTURE_PARSED.traces} initialTab="trace" />
})
