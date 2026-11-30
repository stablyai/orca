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

const marks = {
  teal: { color: '#14b8a6', monogram: 'B' },
  purple: { color: '#8b5cf6', monogram: 'S' }
} as const

const rows: HostHeaderRow[] = [
  base,
  { ...base, key: 'colored', label: 'build-box', mark: marks.teal },
  {
    ...base,
    key: 'wsl',
    hostId: 'runtime:wsl',
    kind: 'runtime',
    label: 'Ubuntu (WSL)',
    detail: 'WSL host',
    mark: marks.purple
  },
  { ...base, key: 'local', hostId: 'local', kind: 'local', label: 'This Mac', detail: 'Local' },
  { ...base, key: 'p', health: 'provisioning', vmState: 'provisioning', mark: marks.teal },
  { ...base, key: 's', health: 'suspended', vmState: 'suspended', mark: marks.teal },
  { ...base, key: 'w', health: 'waking', vmState: 'waking', mark: marks.teal },
  { ...base, key: 'f', health: 'error', vmState: 'resume_failed' },
  { ...base, key: 'x', health: 'error', vmState: 'provision_failed' },
  { ...base, key: 'b', health: 'blocked', mark: marks.teal },
  { ...base, key: 'd', health: 'disconnected', mark: marks.teal }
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
