import { defineFixture } from '../../component-fixtures/component-fixture'
import { InsightsPanel } from './InsightsPanel'
import { FIXTURE_PARSED, FIXTURE_TICKET_EVENTS } from './insights-fixture-data'

export const traces = defineFixture({
  width: 820,
  render: () => <InsightsPanel {...FIXTURE_PARSED} initialTab="traces" />
})

export const costs = defineFixture({
  width: 820,
  render: () => <InsightsPanel {...FIXTURE_PARSED} initialTab="costs" />
})

export const issues = defineFixture({
  width: 820,
  render: () => (
    <InsightsPanel {...FIXTURE_PARSED} ticketEvents={FIXTURE_TICKET_EVENTS} initialTab="issues" />
  )
})

export const empty = defineFixture({
  width: 820,
  render: () => <InsightsPanel traces={[]} costEvents={[]} />
})
