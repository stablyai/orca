import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HostUsageFleetSections, type HostUsageFleetData } from './HostUsageFleetSections'
import { setHostUsageSectionOpen } from './host-usage-fleet-expanded'
import { HOST_USAGE_FIXTURE_HISTORY, HOST_USAGE_FIXTURE_SNAPSHOT } from './host-usage-fixture-fleet'

const data: HostUsageFleetData = {
  hosts: HOST_USAGE_FIXTURE_SNAPSHOT.hosts.items,
  pools: HOST_USAGE_FIXTURE_SNAPSHOT.pools.items,
  history: HOST_USAGE_FIXTURE_HISTORY
}

function frame(): React.JSX.Element {
  return (
    <div className="w-80 rounded-md border border-border bg-popover">
      <HostUsageFleetSections data={data} onOpenHost={() => {}} />
    </div>
  )
}

function openSections(open: boolean): () => void {
  return () => {
    for (const key of ['machines', 'pools', 'pool:ci-pool']) {
      setHostUsageSectionOpen(key, open)
    }
  }
}

export const hostUsageFleetCollapsed = defineFixture({
  width: 320,
  setup: openSections(false),
  render: frame
})

export const hostUsageFleetExpanded = defineFixture({
  width: 320,
  setup: openSections(true),
  render: frame
})
