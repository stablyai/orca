import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { renderResourcePtySummary } from './resource-usage-pty-summary'
import { ResourceUsageStatusSegment } from '../ResourceUsageStatusSegment'
import type {
  HostPtyHealth,
  MemorySnapshot
} from '../../../../../../shared/diagnostics/process-stats-types'
import type { RuntimeHostResourceSample } from '../workspace-attribution/resource-usage-merge-types'

const healthyLocal: HostPtyHealth = { limit: 511, used: 24, orcaOwned: 12 }
const warningLocal: HostPtyHealth = { limit: 511, used: 500, orcaOwned: 20 }
const criticalLocal: HostPtyHealth = { limit: 511, used: 508, orcaOwned: 20 }
const unknownLocal: HostPtyHealth = { limit: null, used: null, orcaOwned: 6 }

const pairedHosts: RuntimeHostResourceSample[] = [
  {
    hostId: 'runtime:env-wheeljack',
    hostLabel: 'Wheeljack',
    worktrees: [],
    pty: { limit: 511, used: 500, orcaOwned: 20 }
  },
  {
    hostId: 'runtime:env-buildbox',
    hostLabel: 'build-box',
    worktrees: [],
    pty: { limit: 4096, used: 32, orcaOwned: 5 }
  },
  {
    hostId: 'runtime:env-legacy',
    hostLabel: 'legacy-server',
    worktrees: []
  }
]

const criticalHosts: RuntimeHostResourceSample[] = [
  {
    hostId: 'runtime:env-overloaded',
    hostLabel: 'ci-runner',
    worktrees: [],
    pty: { limit: 511, used: 508, orcaOwned: 20 }
  }
]

const unknownOwnedHosts: RuntimeHostResourceSample[] = [
  {
    hostId: 'runtime:env-windows',
    hostLabel: 'legacy-win',
    worktrees: [],
    pty: { limit: null, used: null, orcaOwned: 7 }
  }
]

export const healthy = defineFixture({
  width: 448,
  render: () => renderResourcePtySummary({ local: healthyLocal, hosts: [] })
})

export const warning = defineFixture({
  width: 448,
  render: () => renderResourcePtySummary({ local: warningLocal, hosts: [] })
})

export const critical = defineFixture({
  width: 448,
  render: () => renderResourcePtySummary({ local: criticalLocal, hosts: [] })
})

export const unknownCapacity = defineFixture({
  width: 448,
  render: () => renderResourcePtySummary({ local: unknownLocal, hosts: [] })
})

export const pairedHostRows = defineFixture({
  width: 448,
  render: () => renderResourcePtySummary({ local: healthyLocal, hosts: pairedHosts })
})

export const pairedCritical = defineFixture({
  width: 448,
  render: () => renderResourcePtySummary({ local: healthyLocal, hosts: criticalHosts })
})

export const pairedUnknownOwned = defineFixture({
  width: 448,
  render: () => renderResourcePtySummary({ local: unknownLocal, hosts: unknownOwnedHosts })
})

const GiB = 1024 * 1024 * 1024

const ptyHealthSnapshot: MemorySnapshot = {
  app: {
    cpu: 0.4,
    memory: Math.round(1.92 * GiB),
    main: { cpu: 0.1, memory: Math.round(1 * GiB) },
    renderer: { cpu: 0.3, memory: Math.round(0.92 * GiB) },
    other: { cpu: 0, memory: 0 },
    history: []
  },
  worktrees: [
    {
      worktreeId: 'ws-orca',
      worktreeName: 'orca',
      repoId: 'repo-orca',
      repoName: 'orca',
      cpu: 0,
      memory: 30 * 1024 * 1024,
      sessions: [
        { sessionId: 'term-1', paneKey: null, pid: 4201, cpu: 0, memory: 30 * 1024 * 1024 }
      ],
      history: []
    }
  ],
  host: {
    totalMemory: 36 * GiB,
    freeMemory: 8 * GiB,
    availableMemory: 14 * GiB,
    availableMemorySource: 'free-memory',
    usedMemory: 22 * GiB,
    memoryUsagePercent: 61,
    cpuCoreCount: 14,
    loadAverage1m: 2.1,
    pty: warningLocal
  },
  processMemoryMetric: 'footprint',
  totalCpu: 0.4,
  totalMemory: Math.round(1.92 * GiB) + 30 * 1024 * 1024,
  collectedAt: 1
}

export const ptyHealthPopover = defineFixture({
  width: 448,
  store: {
    memorySnapshot: ptyHealthSnapshot,
    workspaceSessionReady: true,
    settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' }
  },
  setup: () => {
    window.api.memory.getSnapshot = async () => ptyHealthSnapshot
    window.api.pty.listSessions = async () => []
  },
  render: () => (
    <div className="flex h-96 items-end justify-end">
      <ResourceUsageStatusSegment />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.click()
  }
})
