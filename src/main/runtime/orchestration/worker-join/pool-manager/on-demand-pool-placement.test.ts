import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createJoinablePool } from '../../db/hosts/joinable-pool-store'
import { defaultHostSettings } from '../../../../../shared/orchestration/hosts/host-registry-contract'
import { parseHostSelector } from '../../../../../shared/orchestration/hosts/host-selector'
import { workNeeds } from '../../../../../shared/orchestration/hosts/host-resources-contract'
import { planSpread } from '../../../../../shared/orchestration/hosts/spread-planner'
import type { PoolManagerStatus } from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import { onDemandPlanPools } from './on-demand-pool-placement'

const status = vi.hoisted((): { current: PoolManagerStatus | null } => ({ current: null }))
vi.mock('./on-demand-pool-controller', () => ({
  poolManagerStatus: () => status.current,
  requestPoolPod: vi.fn()
}))

const POD = { cpu: 2, memoryMib: 4096, ephemeralMib: 10240 }
let db: OrchestrationDb
afterEach(() => db.close())

describe('onDemandPlanPools', () => {
  it('lets spread demand beyond the live hosts grow the pool by pods, up to its max pods', () => {
    db = new OrchestrationDb(':memory:')
    createJoinablePool(db, {
      name: 'k8s',
      maxMembers: 10,
      memberMaxWorkers: null,
      accepts: ['light', 'heavy'],
      labels: {},
      trust: 'restricted',
      size: POD,
      image: `registry.example.com/orca/worker@sha256:${'a'.repeat(64)}`,
      namespace: 'workers',
      storageClass: null,
      storageGib: 10,
      mode: 'on-demand',
      onDemand: {
        minIdle: 0,
        maxPods: 3,
        maxSize: null,
        totalCpu: null,
        totalMemoryMib: null,
        idleTimeoutMinutes: 30
      }
    })
    status.current = {
      connected: true,
      chart: null,
      pods: [{ name: 'k8s-1', state: 'busy', size: POD, problem: null, agents: 2, slots: 2 }],
      counts: { busy: 1, idle: 0, starting: 0, max: 3, queued: 0 },
      lastSyncAt: null,
      lastError: null
    }
    const vm = (id: string) => ({
      ...defaultHostSettings(id),
      maxWorkers: 4,
      environmentId: id,
      name: id,
      facts: null,
      leaseState: 'live' as const,
      load: 0,
      identityChangedAt: null,
      probeError: null,
      logins: null
    })
    const tasks = Array.from({ length: 12 }, (_, index) => ({
      index,
      weight: 'light' as const,
      needs: workNeeds({ weight: 'light' }),
      agent: null,
      projectKeys: [],
      localityKey: ''
    }))
    const plan = planSpread(tasks, {
      on: 'any',
      selector: parseHostSelector('any'),
      hostsByLocality: new Map([['', [vm('vm-1'), vm('vm-2')]]]),
      pools: onDemandPlanPools({ getOrchestrationDb: () => db }),
      projects: new Map(),
      coordinatorLogins: null,
      accounts: new Map()
    })
    const on = plan.map((a) => (a.ok ? a.on : 'refused'))
    expect(on.filter((o) => o === 'any')).toHaveLength(8)
    expect(on.filter((o) => o === 'pool=k8s')).toHaveLength(4)
    expect(on.filter((o) => o === 'refused')).toHaveLength(0)
  })
})
