import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { JoinablePool } from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import { WORKER_JOIN_ERROR_CODES as CODES } from '../../../../../shared/orchestration/worker-join/worker-join-methods'
import { mintJoinLink } from '../join-link-store'
import { insertJoinedWorker, retireJoinedWorker } from '../joined-worker-store'
import { onDemandJoin } from './on-demand-pool-admission'
import { POOL_MANAGER_LINK_LABEL } from './pool-manager-role'
import { forgetPodTokens, notePodTokens } from './pool-pod-tokens'

const ENDPOINT = { addresses: ['10.0.0.5'], port: 6768, publicKeyB64: `${'A'.repeat(43)}=` }
const pool: JoinablePool = {
  name: 'p',
  maxMembers: 2,
  memberMaxWorkers: 1,
  accepts: ['light'],
  labels: {},
  trust: 'restricted',
  size: { cpu: 2, memoryMib: 4096, ephemeralMib: 0 },
  image: `registry.example.com/orca/worker@sha256:${'a'.repeat(64)}`,
  namespace: 'workers',
  storageClass: null,
  storageGib: 10,
  createdAt: '2026-12-01T00:00:00.000Z',
  mode: 'on-demand',
  onDemand: {
    minIdle: 0,
    maxPods: 2,
    maxSize: null,
    totalCpu: null,
    totalMemoryMib: null,
    idleTimeoutMinutes: 30
  }
}

let db: OrchestrationDb
afterEach(() => {
  db.close()
  forgetPodTokens('p')
})

function links() {
  const worker = mintJoinLink(db, { kind: 'pool', pool: 'p', trust: 'restricted' }, ENDPOINT)
  const manager = mintJoinLink(
    db,
    { kind: 'pool', pool: 'p', trust: 'none', label: POOL_MANAGER_LINK_LABEL },
    ENDPOINT
  )
  return { worker: worker.summary, manager: manager.summary }
}

/** The pods the manager reported, each with the hash of its one-time token. */
function managerMade(pods: Record<string, string>) {
  notePodTokens(
    'p',
    Object.entries(pods).map(([name, token]) => ({
      name,
      phase: 'starting' as const,
      size: pool.size,
      createdAtMs: Date.parse('2026-12-01T00:00:00Z'),
      volume: null,
      used: false,
      demand: null,
      problem: null,
      tokenHash: createHash('sha256').update(token).digest('hex')
    }))
  )
}

function join(
  link: ReturnType<typeof links>['worker'],
  role?: 'pool-manager',
  name = 'pod-a',
  podToken: string | undefined = 'token-a'
) {
  return onDemandJoin(
    db,
    pool,
    { link, role, installationId: `install-${Math.random()}`, name, podToken, pendingSeats: 0 },
    () => true
  )
}

describe('onDemandJoin', () => {
  it('admits the manager only through its own link, and no pod through it', () => {
    db = new OrchestrationDb(':memory:')
    managerMade({ 'pod-a': 'token-a' })
    const { worker, manager } = links()
    expect(join(worker, 'pool-manager')).toBe(CODES.linkInvalid)
    expect(join(manager)).toBe(CODES.linkInvalid)
    expect(join(manager, 'pool-manager')).toMatchObject({ accepts: [], maxWorkers: null })
    expect(join(worker)).toMatchObject({ maxWorkers: null })
  })

  it('caps connected pods at max pods plus restart slack', () => {
    db = new OrchestrationDb(':memory:')
    const { worker } = links()
    for (let i = 0; i < 4; i++) {
      insertJoinedWorker(db, {
        environmentId: `env-${i}`,
        tunnelId: `t-${i}`,
        name: `pod-${i}`,
        installationId: `i-${i}`,
        machineKey: `m-${i}`,
        pool: 'p',
        linkId: worker.id,
        credentialHash: 'h'
      })
    }
    expect(join(worker)).toBe(CODES.poolFull)
  })

  it('refuses a pod that names itself after another member (its volume and its row)', () => {
    db = new OrchestrationDb(':memory:')
    const { worker } = links()
    insertJoinedWorker(db, {
      environmentId: 'env-a',
      tunnelId: 't-a',
      name: 'rel-p-abc',
      installationId: 'i-a',
      machineKey: 'm-a',
      pool: 'p',
      linkId: worker.id,
      credentialHash: 'h'
    })
    expect(join(worker, undefined, 'rel-p-abc')).toBe(CODES.installationActive)
  })

  it('admits a pod only as the pod the manager made, with its unused token', () => {
    db = new OrchestrationDb(':memory:')
    managerMade({ 'rel-p-a': 'token-a', 'rel-p-b': 'token-b' })
    const { worker } = links()
    // Another pod's name (e.g. one whose volume outlived it), with this pod's token.
    expect(join(worker, undefined, 'rel-p-b', 'token-a')).toBe(CODES.linkInvalid)
    expect(join(worker, undefined, 'rel-p-c', 'token-a')).toBe(CODES.linkInvalid)
    expect(join(worker, undefined, 'rel-p-a', '')).toBe(CODES.linkInvalid)
    const legit = join(worker, undefined, 'rel-p-a', 'token-a')
    expect(legit).toMatchObject({ maxWorkers: null })
    // Retired by that join: a second one with the same token is refused.
    expect(join(worker, undefined, 'rel-p-a', 'token-a')).toBe(CODES.linkInvalid)
    // A join that fails after admission gives the token back for the pod's retry.
    if (typeof legit !== 'string') {
      legit.releasePodToken?.()
    }
    expect(join(worker, undefined, 'rel-p-a', 'token-a')).toMatchObject({ maxWorkers: null })
    // After a coordinator restart (retired tokens forgotten), the member row that joined still retires it.
    insertJoinedWorker(db, {
      environmentId: 'env-a',
      tunnelId: 't-a',
      name: 'rel-p-a',
      installationId: 'i-a',
      machineKey: 'm-a',
      pool: 'p',
      linkId: worker.id,
      credentialHash: 'h'
    })
    forgetPodTokens('p')
    managerMade({ 'rel-p-a': 'token-a' })
    expect(
      onDemandJoin(
        db,
        pool,
        {
          link: worker,
          role: undefined,
          installationId: 'i-a',
          name: 'rel-p-a',
          podToken: 'token-a',
          pendingSeats: 0
        },
        () => true
      )
    ).toBe(CODES.linkInvalid)
    // Its member retired (host removed in Orca) while the pod still runs: the token stays used.
    retireJoinedWorker(db, 'env-a')
    forgetPodTokens('p')
    managerMade({ 'rel-p-a': 'token-a' })
    expect(join(worker, undefined, 'rel-p-a', 'token-a')).toBe(CODES.linkInvalid)
  })
})
