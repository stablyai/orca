import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import FleetPage from '../fleet/FleetPage'
import { FIXTURE_AT, fixtureFleetHost } from '../fleet/fleet-fixture-hosts'
import { HostRunLocationChipView } from './HostRunLocationChip'
import type { HostRunLocationView } from './use-host-run-location'
import type { FleetSnapshot } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

// Made-up hosts: fixtures never show a real machine's name.
const SERVER_A: HostRunLocationView = {
  location: {
    hostId: 'runtime:env-a',
    name: 'Server A',
    kind: 'coordinator',
    pool: null,
    trust: 'owner'
  },
  // This computer's coordinator lists every paired server too.
  registry: {
    facts: { hostClass: 'server', labels: {}, trust: 'owner' },
    coordinator: { kind: 'local' },
    environmentId: 'env-a'
  },
  ownFleet: true
}

const BUILD_BOX: HostRunLocationView = {
  location: {
    hostId: 'runtime:env-b',
    name: 'build-box-1',
    kind: 'paired',
    pool: null,
    trust: 'owner'
  },
  registry: {
    facts: { hostClass: 'server', labels: {}, trust: 'owner' },
    coordinator: { kind: 'local' },
    environmentId: 'env-b'
  },
  ownFleet: false
}

const SNAPSHOT: FleetSnapshot = {
  at: FIXTURE_AT,
  coordinator: { mode: 'basic' },
  hosts: {
    items: [
      fixtureFleetHost('env-b', 'build-box-1', 1, {
        workers: [
          {
            dispatchId: 'd1',
            taskId: 't1',
            title: 'Fix the flaky upload test',
            agent: 'claude',
            status: 'running',
            startedAt: FIXTURE_AT
          }
        ]
      }),
      fixtureFleetHost('env-c', 'build-box-2', 0, {
        workers: [
          {
            dispatchId: 'd2',
            taskId: 't2',
            title: 'Update the docs index',
            agent: 'codex',
            status: 'running',
            startedAt: FIXTURE_AT
          }
        ]
      })
    ]
  },
  pools: { items: [] },
  projects: { items: [] },
  events: { items: [] }
}

function stubLocalFleet(): void {
  const runtime = window.api.runtime
  const call = runtime.call.bind(runtime)
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof call>[0]) =>
      request.method === 'orchestration.fleetSnapshot'
        ? { ok: true, result: SNAPSHOT }
        : call(request)
  })
}

const environment = (id: string, name: string) => ({
  id,
  name,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: id,
  preferredEndpointId: 'e',
  endpoints: []
})

function ChipThenFleet({ view }: { view: HostRunLocationView }): React.JSX.Element {
  const fleetOpen = useAppStoreFields(['activeView'], (s) => s.activeView === 'fleet')
  return (
    <div className="flex flex-col bg-background">
      <div className="flex items-center gap-1 bg-sidebar p-2 text-[13px] text-sidebar-foreground">
        <span>Verify the worker result</span>
        <HostRunLocationChipView view={view} className="h-4 px-1" />
      </div>
      <div className="h-[420px] border-t border-border">{fleetOpen ? <FleetPage /> : null}</div>
    </div>
  )
}

function clickChip(frame: HTMLElement): Promise<void> {
  frame.querySelector<HTMLElement>('[data-host-run-location]')?.click()
  return new Promise((resolve) => setTimeout(resolve, 800))
}

const store: Partial<AppState> = {
  settings: { ...getDefaultSettings('/tmp'), experimentalFleetDashboard: true },
  runtimeEnvironments: [environment('env-a', 'Server A'), environment('env-b', 'build-box-1')]
}

export const pairedCoordinatorChip = defineFixture({
  width: 640,
  store,
  setup: stubLocalFleet,
  render: () => <ChipThenFleet view={SERVER_A} />,
  interact: clickChip
})

export const workerHostChip = defineFixture({
  width: 640,
  store,
  setup: stubLocalFleet,
  render: () => <ChipThenFleet view={BUILD_BOX} />,
  interact: clickChip
})
