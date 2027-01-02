import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createJoinablePool } from '../../db/hosts/joinable-pool-store'
import { defaultHostSettings } from '#shared/orchestration/hosts/host-registry-contract'
import { parseHostSelector } from '#shared/orchestration/hosts/host-selector'
import { workNeeds } from '#shared/orchestration/hosts/host-resources-contract'
import { planSpread } from '#shared/orchestration/hosts/spread-planner'
import type { PoolManagerStatus } from '#shared/orchestration/worker-join/pool-manager-contract'
import type { JoinablePoolInput } from '#shared/orchestration/worker-join/worker-join-contract'
import { placeOnHosts } from '#shared/orchestration/hosts/host-placement'
import {
  askOnDemandPod,
  heavyPodHosts,
  onDemandPlanPools,
  wakeOnDemandMember
} from './on-demand-pool-placement'
import { insertJoinedWorker } from '../joined-worker-store'
import { requestPoolPod } from './on-demand-pool-controller'

const status = vi.hoisted((): { current: PoolManagerStatus | null } => ({ current: null }))
vi.mock('./on-demand-pool-controller', () => ({
  poolManagerStatus: () => status.current,
  requestPoolPod: vi.fn(() => ({ queued: false })),
  settlePoolDemand: vi.fn()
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
      trust: 'restricted' as const,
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
      pools: onDemandPlanPools({ parts: { orchestration: { getOrchestrationDb: () => db } } }),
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

describe('heavy pod size', () => {
  const HEAVY = { cpu: 8, memoryMib: 16384, ephemeralMib: 51200 }
  const pool: JoinablePoolInput = {
    name: 'k8s',
    maxMembers: 5,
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
      minIdle: 1,
      maxPods: 5,
      maxSize: { cpu: 4, memoryMib: 8192, ephemeralMib: 20480 },
      heavySize: HEAVY,
      totalCpu: null,
      totalMemoryMib: null,
      idleTimeoutMinutes: 30
    }
  }

  it('keeps heavy work off a default pod with free slots and on a heavy one', () => {
    db = new OrchestrationDb(':memory:')
    createJoinablePool(db, pool)
    for (const name of ['k8s-warm', 'k8s-big']) {
      insertJoinedWorker(db, {
        environmentId: `env-${name}`,
        tunnelId: `tunnel-${name}`,
        name,
        installationId: `install-${name}`,
        machineKey: `key-${name}`,
        pool: 'k8s',
        linkId: 'link-1',
        credentialHash: 'hash'
      })
    }
    status.current = {
      connected: true,
      chart: null,
      pods: [
        { name: 'k8s-warm', state: 'idle', size: POD, problem: null, agents: 0, slots: 2 },
        { name: 'k8s-big', state: 'busy', size: HEAVY, problem: null, agents: 1, slots: 8 }
      ],
      counts: { busy: 1, idle: 1, starting: 0, max: 5, queued: 0 },
      lastSyncAt: null,
      lastError: null
    }
    const heavyPods = heavyPodHosts(db)
    const host = (name: string) => ({
      ...defaultHostSettings(`env-${name}`),
      trust: 'restricted' as const,
      maxWorkers: 8,
      environmentId: `env-${name}`,
      name,
      facts: null,
      leaseState: 'live' as const,
      // The warm pod is idler, so it would win on score alone.
      load: name === 'k8s-warm' ? 0 : 1,
      identityChangedAt: null,
      probeError: null,
      logins: null,
      heavyPod: heavyPods.get(`env-${name}`)
    })
    const hosts = [host('k8s-warm'), host('k8s-big')]
    const heavy = placeOnHosts(hosts, { selector: parseHostSelector('any'), weight: 'heavy' })
    expect(heavy.ok && heavy.ordered.map((h) => h.name)).toEqual(['k8s-big'])
    const light = placeOnHosts(hosts, { selector: parseHostSelector('any'), weight: 'light' })
    expect(light.ok && light.ordered[0].name).toBe('k8s-warm')
  })

  it('asks for a pod of at least the heavy size for heavy work, above the per-pod maximum', () => {
    db = new OrchestrationDb(':memory:') // closed by afterEach
    const asked = askOnDemandPod(
      { ...pool, createdAt: '2026-12-01T00:00:00.000Z' },
      'heavy',
      workNeeds({ weight: 'heavy' }),
      {},
      'start-1'
    )
    expect(asked.ok).toBe(true)
    expect(vi.mocked(requestPoolPod)).toHaveBeenLastCalledWith('k8s', 'start-1', {
      cpu: 8,
      memoryMib: 16384,
      ephemeralMib: 51200
    })
  })

  const join = (name: string) =>
    insertJoinedWorker(db, {
      environmentId: `env-${name}`,
      tunnelId: `tunnel-${name}`,
      name,
      installationId: `install-${name}`,
      machineKey: `key-${name}`,
      pool: 'k8s',
      linkId: 'link-1',
      credentialHash: 'hash'
    })
  const candidate = (name: string, heavyPod: boolean | 'unknown' | undefined) => ({
    ...defaultHostSettings(`env-${name}`),
    trust: 'restricted' as const,
    maxWorkers: 8,
    environmentId: `env-${name}`,
    name,
    facts: null,
    leaseState: 'live' as const,
    load: 0,
    identityChangedAt: null,
    probeError: null,
    logins: null,
    heavyPod
  })

  it('before the manager reports, sizes pods by their recorded size and lets heavy work wait', () => {
    db = new OrchestrationDb(':memory:')
    createJoinablePool(db, { ...pool, podSizes: { 'k8s-big': HEAVY } })
    join('k8s-big')
    join('k8s-new')
    status.current = null
    const heavyPods = heavyPodHosts(db)
    expect(heavyPods.get('env-k8s-big')).toBe(true)
    const verdict = placeOnHosts([candidate('k8s-new', heavyPods.get('env-k8s-new'))], {
      selector: parseHostSelector('any'),
      weight: 'heavy'
    })
    expect(verdict.ok).toBe(false)
    expect(!verdict.ok && verdict.roomOnly).toBe(true)
  })

  it('wakes a heavy pod after its idle timeout at the size it had', async () => {
    vi.useFakeTimers()
    try {
      db = new OrchestrationDb(':memory:')
      createJoinablePool(db, {
        ...pool,
        persistentStorage: true,
        podSizes: { 'k8s-big': HEAVY }
      })
      join('k8s-big')
      status.current = null
      let asked = 0
      const woken = wakeOnDemandMember(
        { parts: { orchestration: { getOrchestrationDb: () => db } } },
        'env-k8s-big',
        () => {
          asked++
          return asked > 2
        }
      )
      await vi.advanceTimersByTimeAsync(2_000)
      await woken
      expect(vi.mocked(requestPoolPod)).toHaveBeenLastCalledWith(
        'k8s',
        'wake:env-k8s-big',
        HEAVY,
        'k8s-big'
      )
    } finally {
      vi.useRealTimers()
    }
  })
})
