import type {
  FleetPool,
  FleetSnapshot
} from '../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  FIXTURE_AT as AT,
  fixtureFleetHistory,
  fixtureFleetHost as host
} from '../../fleet/fleet-fixture-hosts'

// Made-up fleet: this computer coordinates two build boxes and a pool of two pods.
const POOL: FleetPool = {
  pool: {
    name: 'ci-pool',
    repoPath: '/work/pools',
    recipeId: 'pod',
    maxMembers: 4,
    memberMaxWorkers: 1,
    idleSuspendSeconds: 600,
    accepts: ['light'],
    labels: {},
    trust: 'none',
    recipeFingerprint: 'f',
    sizes: {
      light: { recipeId: 'pod', recipeFingerprint: 'f', cpu: 4, memoryMib: 16_384, ephemeralMib: 0 }
    }
  },
  members: ['ci-pool-0', 'ci-pool-1'].map((environmentId, i) => ({
    instanceId: `ci-${i}`,
    pool: 'ci-pool',
    sizeClass: 'light' as const,
    environmentId,
    state: 'ready' as const,
    idleSince: i === 1 ? AT : null,
    lastError: null,
    updatedAt: AT
  })),
  waiting: [],
  headroomAt: null
}

function withDisk(free: number, total: number, ramAvailableMib: number, load1: number | null) {
  return {
    facts: {
      os: 'linux',
      appVersion: '1.0.0',
      machineName: null,
      installationId: null,
      agents: null,
      resources: {
        ramTotalMib: 16_384,
        ramAvailableMib,
        cpuCount: 4,
        load1,
        diskFreeMib: free,
        diskTotalMib: total,
        pnpmStore: true
      },
      observedAt: AT
    }
  }
}

export const HOST_USAGE_FIXTURE_SNAPSHOT: FleetSnapshot = {
  at: AT,
  coordinator: { mode: 'basic' },
  hosts: {
    items: [
      host('local', 'this computer', 0, { hostClass: 'coordinator' }),
      host('build-box-1', 'build-box-1', 1, withDisk(60_000, 240_000, 8_100, 0.7)),
      host('build-box-2', 'build-box-2', 3, {
        ...withDisk(9_000, 240_000, 1_300, 3.9),
        leaseState: 'suspect'
      }),
      host('ci-pool-0', 'ci-pool-0', 1, {
        ...withDisk(30_000, 50_000, 2_500, 1.6),
        workers: [
          {
            dispatchId: 'd1',
            taskId: null,
            title: null,
            agent: 'claude',
            status: 'running',
            startedAt: AT
          }
        ],
        labels: { pool: 'ci-pool' },
        maxWorkers: 1
      }),
      host('ci-pool-1', 'ci-pool-1', 0, {
        ...withDisk(44_000, 50_000, 14_000, null),
        labels: { pool: 'ci-pool' },
        maxWorkers: 1
      }),
      host('ci-pool-manager', 'ci-pool-manager', 0, {
        ...withDisk(9_000, 10_000, 600, 0.1),
        labels: { 'orca.dev/pool-manager': 'ci-pool' },
        maxWorkers: 0
      })
    ]
  },
  pools: { items: [POOL] },
  projects: { items: [] },
  events: { items: [] }
}

export const HOST_USAGE_FIXTURE_HISTORY = fixtureFleetHistory([
  { environmentId: 'local', name: null },
  { environmentId: 'build-box-1', name: 'build-box-1' },
  { environmentId: 'build-box-2', name: 'build-box-2' },
  { environmentId: 'ci-pool-0', name: 'ci-pool-0', pool: 'ci-pool' },
  { environmentId: 'ci-pool-1', name: 'ci-pool-1', pool: 'ci-pool' }
])

/** This computer's own status.get answer. */
export const HOST_USAGE_FIXTURE_STATUS = {
  machineName: null,
  hostResources: {
    ramTotalMib: 32_768,
    ramAvailableMib: 13_000,
    cpuCount: 8,
    load1: 2.6,
    diskFreeMib: 180_000,
    diskTotalMib: 480_000,
    pnpmStore: true
  }
}
