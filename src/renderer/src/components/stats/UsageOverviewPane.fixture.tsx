import { defineFixture } from '../../component-fixtures/component-fixture'
import { UsageOverviewPane } from './UsageOverviewPane'
import { installUsageOverviewFixtureApis } from './usage-overview-pane-fixture-api'
import { usageOverviewQwenFixturePack } from './usage-overview-pane-fixture-state'

const beforePack = usageOverviewQwenFixturePack(false)
const afterPack = usageOverviewQwenFixturePack(true)

const fixtureShell = {
  width: 980,
  render: () => (
    <div className="bg-background p-6 text-foreground">
      <UsageOverviewPane />
    </div>
  )
}

/** PR visual proof: combined overview before Qwen Code usage tracking is enabled. */
export const beforeOverview = defineFixture({
  ...fixtureShell,
  store: beforePack.store,
  setup: () => {
    installUsageOverviewFixtureApis(beforePack.apis)
  }
})

/** PR visual proof: overview after Qwen contributes synthetic fixture totals. */
export const afterOverview = defineFixture({
  ...fixtureShell,
  store: afterPack.store,
  setup: () => {
    installUsageOverviewFixtureApis(afterPack.apis)
  }
})
