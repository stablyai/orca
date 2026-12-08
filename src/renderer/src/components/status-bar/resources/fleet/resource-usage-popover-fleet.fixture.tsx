import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { ResourceUsageStatusSegment } from '../ResourceUsageStatusSegment'
import type {
  MemorySnapshot,
  WorktreeMemory
} from '../../../../../../shared/diagnostics/process-stats-types'
import type {
  FleetPool,
  FleetSnapshot
} from '../../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FIXTURE_AT as AT, fixtureFleetHost as host } from '../../../fleet/fleet-fixture-hosts'

// Made-up fleet: this computer coordinates two VMs and a pool of three pods.
const GiB = 1024 * 1024 * 1024
const MiB = 1024 * 1024

const LOCAL_SNAPSHOT: MemorySnapshot = {
  host: {
    totalMemory: 36 * GiB,
    freeMemory: 8 * GiB,
    availableMemory: 14 * GiB,
    availableMemorySource: 'free-memory',
    usedMemory: 22 * GiB,
    memoryUsagePercent: 61,
    cpuCoreCount: 14,
    loadAverage1m: 2.1
  },
  processMemoryMetric: 'footprint',
  collectedAt: 1,
  app: {
    cpu: 3.1,
    memory: Math.round(1.2 * GiB),
    main: { cpu: 1, memory: 300 * MiB },
    renderer: { cpu: 2, memory: 700 * MiB },
    other: { cpu: 0.1, memory: Math.round(0.2 * GiB) },
    history: []
  },
  agentProcesses: { cpu: 0, memory: 0 },
  worktrees: [],
  totalCpu: 3.1,
  totalMemory: Math.round(1.2 * GiB)
}

function worktree(repoName: string, name: string, mb: number, terminals: number): WorktreeMemory {
  return {
    worktreeId: `${repoName}::/work/${name}`,
    worktreeName: name,
    repoId: repoName,
    repoName,
    cpu: terminals * 4.5,
    memory: Math.round(mb * MiB),
    sessions: Array.from({ length: terminals }, (_, i) => ({
      sessionId: `${name}-term-${i}`,
      paneKey: null,
      pid: 4000 + i,
      cpu: 4.5,
      memory: Math.round((mb / terminals) * MiB)
    })),
    history: []
  }
}

const MEMORY_BY_HOST: Record<string, WorktreeMemory[] | null> = {
  'vm-1': [
    worktree('billing-api', 'retry-webhooks', 1800, 3),
    worktree('billing-api', 'main', 620, 1),
    worktree('atlas-web', 'search-ui', 940, 2)
  ],
  'pod-a': [worktree('atlas-web', 'flaky-test', 1100, 2)],
  'vm-2': null
}

const POOL: FleetPool = {
  pool: {
    name: 'sandbox',
    repoPath: '/work/pools',
    recipeId: 'pod',
    maxMembers: 6,
    memberMaxWorkers: 1,
    idleSuspendSeconds: 600,
    accepts: ['light'],
    labels: {},
    trust: 'none',
    recipeFingerprint: 'f',
    sizes: {
      light: { recipeId: 'pod', recipeFingerprint: 'f', cpu: 2, memoryMib: 4096, ephemeralMib: 0 }
    }
  },
  members: ['pod-a', 'pod-b', null].map((environmentId, i) => ({
    instanceId: `sandbox-${['k3f9z', 'q7m2x', 'p0d4c'][i]}`,
    pool: 'sandbox',
    sizeClass: 'light' as const,
    environmentId,
    state: environmentId ? ('ready' as const) : ('creating' as const),
    idleSince: null,
    lastError: null,
    updatedAt: AT
  })),
  waiting: [],
  headroomAt: null
}

const SNAPSHOT: FleetSnapshot = {
  at: AT,
  coordinator: { mode: 'basic' },
  hosts: {
    items: [
      host('local', 'studio-laptop', 0, { hostClass: 'coordinator' }),
      host('vm-1', 'build-vm-1', 3),
      host('vm-2', 'build-vm-2', 0, { leaseState: 'suspect' }),
      host('pod-a', 'sandbox-k3f9z', 1, {
        labels: { pool: 'sandbox' },
        workers: [
          {
            dispatchId: 'd1',
            taskId: null,
            title: 'Fix flaky search test',
            agent: 'claude',
            status: 'running',
            startedAt: AT
          }
        ]
      }),
      host('pod-b', 'sandbox-q7m2x', 0, { labels: { pool: 'sandbox' } })
    ]
  },
  pools: { items: [POOL] },
  projects: { items: [] },
  events: { items: [] }
}

function stubFleet(pick: string | null): () => void {
  return () => {
    window.api.memory.getSnapshot = async () => LOCAL_SNAPSHOT
    window.api.pty.listSessions = async () => []
    const runtime: unknown = window.api.runtime
    Reflect.set(window.api, 'runtime', {
      ...(typeof runtime === 'object' ? runtime : {}),
      call: async ({ method, params }: { method: string; params?: { host?: string } }) => {
        if (method === 'orchestration.fleetSnapshot') {
          return { ok: true, result: SNAPSHOT }
        }
        if (method === 'orchestration.fleetHostMemory') {
          const rows = MEMORY_BY_HOST[params?.host ?? '']
          return rows
            ? { ok: true, result: { worktrees: rows } }
            : { ok: true, result: { worktrees: null } }
        }
        return { ok: false, error: { code: 'method_not_found', message: method } }
      }
    })
    useAppStore.setState((s) => ({
      settings: s.settings ? { ...s.settings, experimentalFleetDashboard: true } : s.settings
    }))
    if (pick) {
      window.sessionStorage.setItem('orca.statusBar.resources.host', pick)
    } else {
      window.sessionStorage.removeItem('orca.statusBar.resources.host')
    }
  }
}

const fleetFixture = {
  width: 412,
  store: { workspaceSessionReady: true, memorySnapshot: LOCAL_SNAPSHOT },
  render: () => (
    <div className="flex h-[640px] items-end justify-end">
      <ResourceUsageStatusSegment />
    </div>
  ),
  interact: async (frame: HTMLElement) => {
    frame.querySelector<HTMLButtonElement>('button[data-resource-manager-trigger]')?.click()
    for (let i = 0; i < 60; i++) {
      await new Promise(requestAnimationFrame)
      const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')
      if (popover?.querySelector('[data-resource-host]')) {
        popover.style.width = '380px'
        popover.style.maxHeight = '600px'
        break
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 600))
  }
}

export const fleetCoordinator380 = defineFixture({ ...fleetFixture, setup: stubFleet('local') })
export const fleetWorker380 = defineFixture({
  ...fleetFixture,
  setup: stubFleet('fleet:local/vm-1')
})
export const fleetOldWorker380 = defineFixture({
  ...fleetFixture,
  setup: stubFleet('fleet:local/vm-2')
})
export const fleetPool380 = defineFixture({
  ...fleetFixture,
  setup: stubFleet('fleet:local/pool/sandbox')
})
export const fleetPod380 = defineFixture({
  ...fleetFixture,
  setup: stubFleet('fleet:local/pod-a')
})

export const fleetPickerOpen380 = defineFixture({
  ...fleetFixture,
  setup: stubFleet('local'),
  interact: async (frame: HTMLElement) => {
    await fleetFixture.interact(frame)
    document
      .querySelector<HTMLButtonElement>('[data-resource-host] button[role="combobox"]')
      ?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
