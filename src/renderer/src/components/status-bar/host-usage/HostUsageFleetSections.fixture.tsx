import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { FleetPool } from '../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { HostUsageFleetSections, type HostUsageFleetData } from './HostUsageFleetSections'
import { setHostUsageSectionOpen } from './host-usage-fleet-expanded'
import { FIXTURE_AT as AT, fixtureFleetHost as host } from '../../fleet/fleet-fixture-hosts'

const pool: FleetPool = {
  pool: {
    name: 'sandbox',
    repoPath: '/repo',
    recipeId: 'pod',
    maxMembers: 6,
    memberMaxWorkers: 1,
    idleSuspendSeconds: 600,
    accepts: ['light'],
    labels: {},
    trust: 'none',
    recipeFingerprint: 'f'
  },
  members: [
    {
      instanceId: 'm1',
      pool: 'sandbox',
      environmentId: 'p1',
      state: 'ready',
      idleSince: null,
      lastError: null,
      updatedAt: AT
    },
    {
      instanceId: 'm2',
      pool: 'sandbox',
      environmentId: 'p2',
      state: 'ready',
      idleSince: AT,
      lastError: null,
      updatedAt: AT
    },
    {
      instanceId: 'm3',
      pool: 'sandbox',
      environmentId: null,
      state: 'creating',
      idleSince: null,
      lastError: null,
      updatedAt: AT
    }
  ],
  waiting: [],
  headroomAt: null
}

const data: HostUsageFleetData = {
  hosts: [
    host('w1', 'build-vm-1', 3),
    host('w2', 'build-vm-2', 0, { leaseState: 'suspect' }),
    host('w3', 'test-box', 1, { maxWorkers: null }),
    host('p1', 'sandbox-a', 1, { labels: { pool: 'sandbox' } }),
    host('p2', 'sandbox-b', 0, { labels: { pool: 'sandbox' } })
  ],
  pools: [pool]
}

function frame(): React.JSX.Element {
  return (
    <div className="w-72 rounded-md border border-border bg-popover">
      <HostUsageFleetSections data={data} onOpenHost={() => {}} />
    </div>
  )
}

export const hostUsageFleetCollapsed = defineFixture({
  width: 288,
  setup: () => {
    for (const key of ['machines', 'pools', 'pool:sandbox']) {
      setHostUsageSectionOpen(key, false)
    }
  },
  render: frame
})

export const hostUsageFleetExpanded = defineFixture({
  width: 288,
  setup: () => {
    for (const key of ['machines', 'pools', 'pool:sandbox']) {
      setHostUsageSectionOpen(key, true)
    }
  },
  render: frame
})
