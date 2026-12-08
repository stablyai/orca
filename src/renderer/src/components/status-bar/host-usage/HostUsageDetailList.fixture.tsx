import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { FleetHostAgents } from '../../../../../shared/orchestration/fleet-dashboard/fleet-host-agents'
import { HostUsageDetailList } from './HostUsageDetailList'

const resources = {
  ramTotalMib: 65_536,
  ramAvailableMib: 22_528,
  cpuCount: 16,
  load1: 5.42,
  diskFreeMib: 412_000,
  pnpmStore: true
}

const agents: FleetHostAgents = { agents: [], working: 6, waiting: 2, idle: 38 }

export const hostUsageDetails = defineFixture({
  width: 288,
  render: () => (
    <div className="w-72 rounded-md border border-border bg-popover">
      <HostUsageDetailList
        resources={resources}
        cpuPercent={34}
        agents={agents}
        startedToday={11}
      />
    </div>
  )
})

export const hostUsageDetailsAgentsLoading = defineFixture({
  width: 288,
  render: () => (
    <div className="w-72 rounded-md border border-border bg-popover">
      <HostUsageDetailList resources={resources} cpuPercent={34} agents={null} startedToday={0} />
    </div>
  )
})
