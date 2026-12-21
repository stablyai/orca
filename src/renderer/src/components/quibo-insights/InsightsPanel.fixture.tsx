import { defineFixture } from '../../component-fixtures/component-fixture'
import { InsightsPanel } from './InsightsPanel'
import { FIXTURE_PARSED } from './insights-fixture-data'

export const traces = defineFixture({
  width: 820,
  render: () => <InsightsPanel {...FIXTURE_PARSED} initialTab="traces" />
})

export const costs = defineFixture({
  width: 820,
  render: () => <InsightsPanel {...FIXTURE_PARSED} initialTab="costs" />
})

export const empty = defineFixture({
  width: 820,
  render: () => <InsightsPanel traces={[]} costEvents={[]} />
})
