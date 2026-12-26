import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { HostHeaderRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { HostSectionHeader } from './HostSectionHeader'

const base: HostHeaderRow = {
  type: 'host-header',
  key: 'host:runtime:vm',
  hostId: 'runtime:vm',
  kind: 'runtime',
  label: 'feature-login VM',
  detail: 'Orca server',
  health: 'available',
  collapsed: false,
  count: 1
}

const rows: HostHeaderRow[] = [
  base,
  {
    ...base,
    key: 'custom-label',
    label: 'Build server',
    sidebarAppearance: { icon: 'cloud', displayMode: 'icon-label' }
  },
  {
    ...base,
    key: 'custom-icon',
    label: 'Studio Mac',
    sidebarAppearance: { icon: 'laptop', displayMode: 'icon-only' }
  },
  {
    ...base,
    key: 'name-only',
    label: 'Release runner',
    sidebarAppearance: { icon: 'monitor', displayMode: 'name-only' }
  },
  { ...base, key: 'p', health: 'provisioning', vmState: 'provisioning' },
  { ...base, key: 's', health: 'suspended', vmState: 'suspended' },
  { ...base, key: 'w', health: 'waking', vmState: 'waking' },
  { ...base, key: 'f', health: 'error', vmState: 'resume_failed' },
  { ...base, key: 'x', health: 'error', vmState: 'provision_failed' },
  { ...base, key: 'd', health: 'disconnected' }
]

export const vmLifecycle = defineFixture({
  width: 300,
  render: () => (
    <div className="flex flex-col gap-1 bg-sidebar py-2">
      {rows.map((row) => (
        <HostSectionHeader key={row.key} row={row} onToggle={() => undefined} />
      ))}
    </div>
  )
})
