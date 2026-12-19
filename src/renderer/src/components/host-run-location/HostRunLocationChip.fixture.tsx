import { defineFixture } from '../../component-fixtures/component-fixture'
import { HostRunLocationChipView } from './HostRunLocationChip'
import type { HostRunLocationView } from './use-host-run-location'

// Made-up hosts: fixtures never show a real machine's name.
const VIEWS: HostRunLocationView[] = [
  {
    location: { hostId: 'local', name: 'demo-laptop', kind: 'local', pool: null, trust: null },
    registry: null,
    ownFleet: false
  },
  {
    location: {
      hostId: 'local',
      name: 'demo-laptop',
      kind: 'coordinator',
      pool: null,
      trust: 'owner'
    },
    registry: null,
    ownFleet: true
  },
  {
    location: {
      hostId: 'runtime:paired-1',
      name: 'build-server',
      kind: 'paired',
      pool: null,
      trust: 'restricted'
    },
    registry: null,
    ownFleet: false
  },
  {
    location: {
      hostId: 'runtime:vm-1',
      name: 'worker-vm-2',
      kind: 'vm',
      pool: null,
      trust: 'owner'
    },
    registry: null,
    ownFleet: false
  },
  {
    location: {
      hostId: 'runtime:pod-1',
      name: 'pool-light-7f3c',
      kind: 'pod',
      pool: 'light',
      trust: 'restricted'
    },
    registry: {
      facts: { hostClass: 'ephemeral', labels: { pool: 'light' }, trust: 'restricted' },
      coordinator: { kind: 'local' },
      environmentId: 'pod-1'
    },
    ownFleet: false
  },
  {
    location: { hostId: 'ssh:devbox', name: 'devbox', kind: 'ssh', pool: null, trust: null },
    registry: null,
    ownFleet: false
  }
]

export const kinds = defineFixture({
  width: 360,
  render: () => (
    <div className="flex flex-col items-start gap-2 bg-background p-2">
      {VIEWS.map((view) => (
        <HostRunLocationChipView
          key={`${view.location.hostId}:${view.location.kind}`}
          view={view}
        />
      ))}
    </div>
  )
})

export const podTooltip = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-36 items-start justify-end border-b border-border bg-background p-2">
      <HostRunLocationChipView view={VIEWS[4]} />
    </div>
  ),
  interact: async (frame) => {
    const chip = frame.querySelector<HTMLElement>('[data-host-run-location="pod"]')
    chip?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await new Promise((resolve) => setTimeout(resolve, 700))
  }
})
