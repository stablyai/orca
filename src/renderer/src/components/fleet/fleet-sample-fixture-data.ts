import type {
  FleetHost,
  FleetHostWorker,
  FleetPool,
  FleetSnapshot
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type {
  FleetHistory,
  FleetHistoryWork
} from '../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import { fixtureFleetHost } from './fleet-fixture-hosts'

// A made-up fleet for fixtures and screenshots: a laptop coordinating two build boxes, a GPU node and a
// two-pod CI pool. Every name here is neutral sample data.
export const SAMPLE_NOW_MS = Date.now()
const NOW = SAMPLE_NOW_MS
export const SAMPLE_NOW_ISO = new Date(NOW).toISOString()
export const sampleAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString()

export const SAMPLE_POOL_NAME = 'ci-pool'

function sampleWorker(
  dispatchId: string,
  title: string,
  agent: string | null,
  startedMinutesAgo: number,
  extra: Partial<FleetHostWorker> = {}
): FleetHostWorker {
  return {
    dispatchId,
    taskId: null,
    title,
    agent,
    status: 'dispatched',
    startedAt: sampleAgo(startedMinutesAgo),
    ...extra
  }
}

function sampleHost(
  id: string,
  name: string,
  workers: FleetHostWorker[],
  resources: { cpus: number; ramGib: number; freeGib: number; load1: number; diskGib: number },
  extra: Partial<FleetHost> = {}
): FleetHost {
  const base = fixtureFleetHost(id, name, workers.length, { trust: 'restricted', ...extra })
  return {
    ...base,
    workers,
    facts: base.facts && {
      ...base.facts,
      observedAt: SAMPLE_NOW_ISO,
      resources: {
        ramTotalMib: resources.ramGib * 1024,
        ramAvailableMib: resources.freeGib * 1024,
        cpuCount: resources.cpus,
        load1: resources.load1,
        diskFreeMib: resources.diskGib * 1024,
        pnpmStore: true
      }
    },
    lease: {
      lastSeenAt: sampleAgo(0),
      suspectSince: null,
      awaySince: null,
      awayReason: null,
      lostAt: null,
      lostReason: null,
      condition: null,
      awayExpected: false,
      evidence: null
    } satisfies FleetHost['lease']
  }
}

export const SAMPLE_HOSTS: FleetHost[] = [
  sampleHost(
    'local',
    'Laptop',
    // This computer's own chat workers: no terminal, so no agent CLI; their state is read.
    [
      sampleWorker('ctx_flaky', 'Find the flaky checkout test', null, 14, { activity: 'working' }),
      sampleWorker('ctx_ready', 'Check release readiness', null, 52, { activity: 'idle' }),
      sampleWorker('ctx_lost', 'Summarize the API changes', null, 75, { activity: null })
    ],
    { cpus: 12, ramGib: 32, freeGib: 13, load1: 2.6, diskGib: 184 },
    { hostClass: 'coordinator' }
  ),
  sampleHost(
    'env-build-box-1',
    'build-box-1',
    [
      sampleWorker('ctx_coder', 'Build the new checkout flow', 'claude', 26),
      sampleWorker('ctx_reviewer', 'Review the checkout flow', 'codex', 9)
    ],
    { cpus: 16, ramGib: 64, freeGib: 38, load1: 5.8, diskGib: 412 }
  ),
  sampleHost(
    'env-build-box-2',
    'build-box-2',
    [sampleWorker('ctx_limits', 'Add API rate limits', 'codex', 41)],
    { cpus: 16, ramGib: 64, freeGib: 47, load1: 3.1, diskGib: 356 }
  ),
  sampleHost('env-gpu-node', 'gpu-node', [], {
    cpus: 32,
    ramGib: 128,
    freeGib: 112,
    load1: 0.4,
    diskGib: 1730
  }),
  sampleHost(
    'env-ci-pool-7f2a',
    'ci-pool-7f2a',
    [sampleWorker('ctx_e2e', 'Run the e2e suite', 'claude', 6)],
    { cpus: 4, ramGib: 8, freeGib: 5, load1: 1.2, diskGib: 40 },
    { labels: { pool: SAMPLE_POOL_NAME }, maxWorkers: 1, accepts: ['light'] }
  ),
  sampleHost(
    'env-ci-pool-9c41',
    'ci-pool-9c41',
    [],
    { cpus: 4, ramGib: 8, freeGib: 7, load1: 0.1, diskGib: 42 },
    { labels: { pool: SAMPLE_POOL_NAME }, maxWorkers: 1, accepts: ['light'] }
  ),
  // The pool's manager runs it and takes no work: Fleet shows it on the pool, never as a member.
  sampleHost(
    'env-ci-pool-manager',
    'ci-pool-manager',
    [],
    { cpus: 1, ramGib: 1, freeGib: 0.6, load1: 0.1, diskGib: 10 },
    { labels: { 'orca.dev/pool-manager': SAMPLE_POOL_NAME }, maxWorkers: 0 }
  )
]

export const SAMPLE_POOL: FleetPool = {
  pool: {
    name: SAMPLE_POOL_NAME,
    repoPath: '/work/pools',
    recipeId: 'ci-pod',
    maxMembers: 4,
    memberMaxWorkers: 1,
    idleSuspendSeconds: 900,
    accepts: ['light'],
    labels: {},
    trust: 'restricted',
    recipeFingerprint: 'sample',
    sizes: {
      light: {
        recipeId: 'ci-pod',
        recipeFingerprint: 'sample',
        cpu: 4,
        memoryMib: 8192,
        ephemeralMib: 0
      }
    }
  },
  members: [
    ['ci-pool-7f2a', 'env-ci-pool-7f2a'],
    ['ci-pool-9c41', 'env-ci-pool-9c41']
  ].map(([instanceId, environmentId], i) => ({
    instanceId,
    pool: SAMPLE_POOL_NAME,
    sizeClass: 'light' as const,
    environmentId,
    state: 'ready' as const,
    idleSince: i === 1 ? sampleAgo(4) : null,
    lastError: null,
    updatedAt: sampleAgo(20)
  })),
  waiting: [],
  headroomAt: null
}

export const SAMPLE_SNAPSHOT: FleetSnapshot = {
  at: SAMPLE_NOW_ISO,
  coordinator: { mode: 'basic' },
  hosts: { items: SAMPLE_HOSTS },
  pools: { items: [SAMPLE_POOL] },
  projects: { items: [] },
  events: { items: [] }
}

function work(
  id: string,
  title: string,
  agent: string,
  place: FleetHistoryWork['place'],
  startedMinutesAgo: number,
  minutes: number,
  outcome: FleetHistoryWork['outcome'] = 'done'
): FleetHistoryWork {
  return {
    dispatchId: id,
    taskId: null,
    title,
    agent,
    place,
    startedAt: sampleAgo(startedMinutesAgo),
    endedAt: sampleAgo(startedMinutesAgo - minutes),
    outcome,
    openable: true
  }
}

const BOX_1 = { environmentId: 'env-build-box-1', name: 'build-box-1', pool: null }
const BOX_2 = { environmentId: 'env-build-box-2', name: 'build-box-2', pool: null }
const GPU = { environmentId: 'env-gpu-node', name: 'gpu-node', pool: null }
const POD_A = { environmentId: 'env-ci-pool-7f2a', name: 'ci-pool-7f2a', pool: SAMPLE_POOL_NAME }
const POD_B = { environmentId: 'env-ci-pool-9c41', name: 'ci-pool-9c41', pool: SAMPLE_POOL_NAME }
const POD_OLD = { environmentId: 'env-ci-pool-3b18', name: 'ci-pool-3b18', pool: SAMPLE_POOL_NAME }

export const SAMPLE_HISTORY: FleetHistory = {
  at: SAMPLE_NOW_ISO,
  since: sampleAgo(24 * 60),
  truncated: false,
  work: [
    work('h1', 'Review the cart totals fix', 'codex', BOX_1, 58, 12),
    work('h2', 'Fix the cart totals rounding', 'claude', BOX_1, 95, 31),
    work('h3', 'Bump the payment SDK', 'claude', BOX_1, 170, 18, 'failed'),
    work('h4', 'Split the checkout page bundle', 'claude', BOX_1, 260, 44),
    work('h5', 'Document the rate limit headers', 'codex', BOX_2, 75, 9),
    work('h6', 'Load-test the search API', 'claude', BOX_2, 210, 36),
    work('h7', 'Retrain the ranking model', 'claude', GPU, 320, 140),
    work('h8', 'Hunt the flaky login test', 'claude', POD_A, 34, 15),
    work('h9', 'Run the e2e suite', 'claude', POD_B, 66, 22),
    work('h10', 'Rerun the visual diff suite', 'codex', POD_OLD, 140, 11, 'moved'),
    work('h11', 'Shard the integration tests', 'claude', POD_A, 190, 27)
  ],
  pods: [
    {
      id: 1,
      at: sampleAgo(48),
      pool: SAMPLE_POOL_NAME,
      pod: 'ci-pool-9c41',
      change: 'resumed',
      reason: null
    },
    {
      id: 2,
      at: sampleAgo(120),
      pool: SAMPLE_POOL_NAME,
      pod: 'ci-pool-3b18',
      change: 'deleted',
      reason: 'idle 15 min'
    },
    {
      id: 3,
      at: sampleAgo(205),
      pool: SAMPLE_POOL_NAME,
      pod: 'ci-pool-7f2a',
      change: 'created',
      reason: 'light'
    },
    {
      id: 4,
      at: sampleAgo(300),
      pool: SAMPLE_POOL_NAME,
      pod: 'ci-pool-9c41',
      change: 'created',
      reason: 'light'
    }
  ]
}
