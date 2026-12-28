import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { createJoinablePool } from '../db/hosts/joinable-pool-store'
import { linkHostRepo } from '../db/hosts/host-repo-store'
import { parseHostSelector } from '#shared/orchestration/hosts/host-selector'
import { insertJoinedWorker } from '../worker-join/joined-worker-store'
import { setCoordinatorWorkerTunnels } from '../worker-join/coordinator-worker-tunnels-instance'
import type { CoordinatorWorkerTunnels } from '../worker-join/coordinator-worker-tunnels'
import { poolJobSeed } from './host-job-pool-worktree'

let db: OrchestrationDb
afterEach(() => db.close())

describe('poolJobSeed', () => {
  it('lets a new pod clone the job’s repo while another member already has the worktree', async () => {
    db = new OrchestrationDb(':memory:')
    createJoinablePool(db, {
      name: 'ci-pool',
      maxMembers: 5,
      memberMaxWorkers: null,
      accepts: ['light', 'heavy'],
      labels: {},
      trust: 'restricted',
      size: { cpu: 2, memoryMib: 4096, ephemeralMib: 0 },
      image: `registry.example.com/orca/worker@sha256:${'a'.repeat(64)}`,
      namespace: 'ci',
      storageClass: null,
      storageGib: 10,
      mode: 'on-demand',
      onDemand: {
        minIdle: 0,
        maxPods: 5,
        maxSize: null,
        totalCpu: null,
        totalMemoryMib: null,
        idleTimeoutMinutes: 30
      }
    })
    insertJoinedWorker(db, {
      environmentId: 'env-build-box-1',
      tunnelId: 'tunnel-build-box-1',
      name: 'build-box-1',
      installationId: 'install-build-box-1',
      machineKey: 'key-build-box-1',
      pool: 'ci-pool',
      linkId: 'link-ci-pool',
      credentialHash: 'hash'
    })
    linkHostRepo(db, 'env-build-box-1', 'acme/app', '/src/app')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: poolJobSeed reads only isConnected.
    setCoordinatorWorkerTunnels({ isConnected: () => true } as unknown as CoordinatorWorkerTunnels)

    const seed = await poolJobSeed(
      { parts: { orchestration: { getOrchestrationDb: () => db } } },
      parseHostSelector('pool=ci-pool'),
      'path:/work/app',
      'acme/app',
      async (environmentId) => environmentId === 'env-build-box-1'
    )

    expect(seed).toEqual({
      pool: 'ci-pool',
      hostRepo: 'acme/app',
      checkout: '/src/app',
      path: '/work/app'
    })
  })
})
