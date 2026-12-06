import { defineFixture } from '../../component-fixtures/component-fixture'
import { UsageOverviewPane } from './UsageOverviewPane'
import { installUsageOverviewFixtureApis } from './usage-overview-pane-fixture-api'
import { usageOverviewCopilotFixturePack } from './usage-overview-pane-fixture-state'

const beforePack = usageOverviewCopilotFixturePack(false)
const afterPack = usageOverviewCopilotFixturePack(true)

const fixtureShell = {
  width: 980,
  render: () => (
    <div className="bg-background p-6 text-foreground">
      <UsageOverviewPane />
    </div>
  )
}

/** PR visual proof: combined overview before Copilot usage tracking is enabled. */
export const beforeOverview = defineFixture({
  ...fixtureShell,
  store: beforePack.store,
  setup: () => {
    installUsageOverviewFixtureApis(beforePack.apis)
  }
})

/** PR visual proof: overview after Copilot contributes synthetic fixture totals. */
export const afterOverview = defineFixture({
  ...fixtureShell,
  store: afterPack.store,
  setup: () => {
    installUsageOverviewFixtureApis(afterPack.apis)
  }
})
