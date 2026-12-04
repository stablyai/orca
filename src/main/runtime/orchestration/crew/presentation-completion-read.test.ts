import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { OrcaRuntimeService } from '../../orca-runtime'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { WorkerApprovalPayloadSchema } from '../../../../shared/orchestration/approvals/worker-approval-payload'
import { OrchestrationDb } from '../db/orchestration-db'
import {
  OrchestrationReaderClient,
  orchestrationReader
} from '../db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../db/reader-worker/orchestration-reader-protocol'
import { orchestrationProjectionFacts } from './orchestration-projection-facts'
import { subscribeWorkerApprovals } from './worker-approval-stream'

let directory: string
let path: string
let db: OrchestrationDb
let reader: OrchestrationReaderClient | undefined

// Control delivery at the thread boundary while exercising the real reader protocol and SQL.
class ControlledReader extends EventEmitter {
  readonly requests: OrchestrationReaderRequest[] = []
  postMessage(request: OrchestrationReaderRequest): void {
    this.requests.push(request)
  }
  unref(): void {}
  terminate(): Promise<number> {
    return Promise.resolve(0)
  }
  capture(): () => void {
    const request = this.requests.shift()
    if (!request) {
      throw new Error('Expected a completion read')
    }
    const response = handleOrchestrationRead(request)
    return () => this.emit('message', response)
  }
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-presentation-completion-'))
  path = join(directory, 'orchestration.db')
  db = new OrchestrationDb(path)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  db.close()
  await reader?.close()
  reader = undefined
  closeOrchestrationReader()
  rmSync(directory, { recursive: true, force: true })
})

it('keeps the last completion snapshot while a reply is missing and refreshes after the timeout', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  const stamp = new Date(now).toISOString()
  const run = db.createRun({
    objective: 'Read completions',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  function add(
    connection: Database.Database,
    id: string,
    status = 'completed',
    session = `session_${id}`
  ) {
    connection
      .prepare(`INSERT INTO dispatch_contexts
      (id, run_id, task_id, assignee_orca_session_id, status, completed_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, run.id, `task_${id}`, session, status, status === 'completed' ? stamp : null, stamp)
  }
  add(db.db, 'first')
  add(db.db, 'active_a', 'dispatched', 'worker_session')

  const workers = controlReader()

  const read = () =>
    db
      .listSessionDispatchesForPresentation(now)
      .map(({ dispatch }) => dispatch.id)
      .sort()
  expect(read()).toEqual(['active_a'])
  workers[0].capture()()
  await vi.advanceTimersByTimeAsync(0)
  expect(read()).toEqual(['active_a', 'first'])

  const external = new Database(path)
  try {
    add(external, 'second')
    expect(read()).toEqual(['active_a', 'first'])
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'completed', completed_at = ? WHERE id = 'active_a'"
      )
      .run(stamp)
    add(db.db, 'active_b', 'dispatched', 'worker_session')
    await vi.advanceTimersByTimeAsync(100)
    expect(read()).toEqual(['active_b', 'first'])
    expect(workers[0].requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_250)
    expect(read()).toEqual(['active_b', 'first'])
    expect(workers).toHaveLength(2)
    const deliver = workers[1].capture()
    add(db.db, 'third')
    add(external, 'fourth')
    expect(read()).toEqual(['active_b', 'first', 'third'])
    deliver()
    await vi.advanceTimersByTimeAsync(0)
    expect(read()).toEqual(['active_b', 'first', 'second', 'third'])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(read()).toEqual(['active_b', 'first', 'second', 'third'])
    for (let index = 0; index < 65; index++) {
      add(db.db, `burst_${index}`)
    }
    const whileOverflowed = read()
    expect(whileOverflowed).toContain('active_b')
    expect(whileOverflowed).not.toContain('fourth')
    workers[1].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(read()).toEqual(whileOverflowed)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(read()).toEqual(whileOverflowed)
    expect(workers[1].requests).toHaveLength(1)
    workers[1].emit('exit', 9)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(read()).toEqual(whileOverflowed)
    expect(workers).toHaveLength(3)
    workers[2].capture()()
    await vi.advanceTimersByTimeAsync(0)
    const refreshed = read()
    expect(refreshed).toHaveLength(70)
    expect(refreshed).toContain('burst_64')
    expect(refreshed).toContain('fourth')
  } finally {
    external.close()
  }
})

function controlReader(
  factory: () => ControlledReader = () => new ControlledReader()
): ControlledReader[] {
  const workers: ControlledReader[] = []
  reader = new OrchestrationReaderClient(() => {
    const worker = factory()
    workers.push(worker)
    return worker
  }, 250)
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(reader.read.bind(reader))
  return workers
}

function completedDispatch(now: number, id: string): void {
  const run = db.createRun({
    objective: 'Observe a completed worker',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.createTask({ runId: run.id, spec: 'Observe a completion' })
  const stamp = new Date(now).toISOString()
  db.db
    .prepare(`INSERT INTO dispatch_contexts
    (id, run_id, task_id, assignee_orca_session_id, status, completed_at, created_at)
    VALUES (?, ?, ?, 'b1f0c2d4-0000-4000-8000-000000000001', 'completed', ?, ?)`)
    .run(id, run.id, task.id, stamp, stamp)
}

function burstCompletions(now: number, first: number, count = 65): void {
  const seed = db.getDispatchContextById('seed')!
  const stamp = new Date(now).toISOString()
  const insert = db.db.prepare(`INSERT INTO dispatch_contexts
    (id, run_id, task_id, assignee_orca_session_id, status, completed_at, created_at)
    VALUES (?, ?, ?, ?, 'completed', ?, ?)`)
  db.withoutWorkerStatusNotice(() => {
    for (let index = first; index < first + count; index++) {
      insert.run(
        `burst-${index}`,
        seed.run_id,
        seed.task_id,
        `b1f0c2d4-0000-4000-8000-${String(index + 2).padStart(12, '0')}`,
        stamp,
        stamp
      )
    }
  })
}

function watchPairedCompletions() {
  const runtime = new OrcaRuntimeService(null)
  runtime.setOrchestrationDb(db)
  let snapshot = runtime.readAgentOrchestrationSince()
  let ids: string[] = []
  const detach = runtime.onClientEvent((event) => {
    if (event.type === 'agentOrchestrationChanged') {
      snapshot = runtime.readAgentOrchestrationSince(snapshot.revision)
      if ('contexts' in snapshot) {
        ids = Object.values(snapshot.contexts).map((context) => context.dispatchId)
      }
    }
  })
  return { ids: () => ids, detach }
}

it('catches up a paired reader after a snapshot overflows its local replay keys', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'seed')
  const workers = controlReader()
  const paired = watchPairedCompletions()
  try {
    const stale = workers[0].capture()
    burstCompletions(now, 0)
    const shown = db.listSessionDispatchesForPresentation(now).map(({ dispatch }) => dispatch.id)
    stale()
    await vi.advanceTimersByTimeAsync(999)
    expect(paired.ids().sort()).toEqual(shown.sort())
    expect(workers[0].requests).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(1)
    expect(workers[0].requests).toHaveLength(1)
    workers[0].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(paired.ids()).toHaveLength(66)
    expect(paired.ids()).toContain('burst-64')
  } finally {
    paired.detach()
  }
})

it('keeps acknowledged completions visible when a stale overflowed reply arrives', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'seed')
  const workers = controlReader()
  const read = () => db.listSessionDispatchesForPresentation(now).map(({ dispatch }) => dispatch.id)
  read()
  workers[0].capture()()
  await vi.advanceTimersByTimeAsync(0)
  expect(read()).toEqual(['seed'])

  const writer = new Database(path)
  try {
    writer.prepare("UPDATE dispatch_contexts SET status = 'failed' WHERE id = 'seed'").run()
    expect(read()).toEqual(['seed'])
    const stale = workers[0].capture()
    burstCompletions(now, 0)
    const shown = read()
    expect(shown).toHaveLength(66)
    expect(shown).toContain('burst-64')
    stale()
    await vi.advanceTimersByTimeAsync(0)
    expect(read()).toEqual(shown)
  } finally {
    writer.close()
  }
})

it('wakes a paired reader when the first transaction commits after the sweep', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now - 86_400_000, 'late-commit')
  db.db.exec('BEGIN')
  db.withoutWorkerStatusNotice(() => {
    db.db
      .prepare("UPDATE dispatch_contexts SET completed_at = ? WHERE id = 'late-commit'")
      .run(new Date(now).toISOString())
  })
  const workers = controlReader()
  const paired = watchPairedCompletions()
  try {
    await vi.advanceTimersByTimeAsync(15_000)
    expect(workers).toHaveLength(0)
    db.db.prepare('COMMIT').run()
    await vi.advanceTimersByTimeAsync(1)
    expect(workers).toHaveLength(1)
    workers[0].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(paired.ids()).toEqual(['late-commit'])
  } finally {
    paired.detach()
  }
})

it('sweeps a missed transaction wake without another presentation read', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'missed-wake')
  db.db.exec('BEGIN')
  const workers = controlReader()
  vi.spyOn(db.db, 'onTransactionEnd').mockReturnValue(() => {})
  const paired = watchPairedCompletions()
  try {
    await vi.advanceTimersByTimeAsync(500)
    db.db.exec('COMMIT')
    expect(workers).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(11_501)
    expect(workers).toHaveLength(1)
    workers[0].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(paired.ids()).toEqual(['missed-wake'])
  } finally {
    paired.detach()
  }
})

it('keeps only one follow-up pending during repeated completion floods', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'seed')
  const workers = controlReader()
  const read = () => db.listSessionDispatchesForPresentation(now)
  read()
  let deliver = workers[0].capture()
  let inserted = 0
  for (const burstSize of [65, 130, 195]) {
    burstCompletions(now, inserted, burstSize)
    inserted += burstSize
    read()
    deliver()
    await vi.advanceTimersByTimeAsync(0)
    read()
    for (let tick = 0; tick < 9; tick++) {
      await vi.advanceTimersByTimeAsync(100)
      read()
      expect(workers[0].requests).toHaveLength(0)
    }
    await vi.advanceTimersByTimeAsync(100)
    expect(workers[0].requests).toHaveLength(1)
    deliver = workers[0].capture()
  }
  deliver()
  await vi.advanceTimersByTimeAsync(0)
  expect(read()).toHaveLength(391)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(workers[0].requests).toHaveLength(0)
})

it('publishes the first completion to a paired snapshot reader waiting for a client event', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'paired-completion')
  const runtime = new OrcaRuntimeService(null)
  runtime.setOrchestrationDb(db)
  const workers = controlReader()
  const published: string[][] = []
  const initial = runtime.readAgentOrchestrationSince()
  expect(initial).toMatchObject({ contexts: {} })
  const detach = runtime.onClientEvent((event) => {
    if (event.type === 'agentOrchestrationChanged') {
      const reply = runtime.readAgentOrchestrationSince(initial.revision)
      if ('contexts' in reply) {
        published.push(Object.values(reply.contexts).map((context) => context.dispatchId))
      }
    }
  })
  try {
    workers[0].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(published).toEqual([['paired-completion']])
  } finally {
    detach()
  }
})

it('reuses approval reports when a presented worker becomes available', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'approval-completion')
  const workers = controlReader()
  const approval = WorkerApprovalPayloadSchema.parse({
    v: 1,
    approvalId: 'approval',
    state: 'answered',
    worker: { handle: 'worker', dispatchId: 'approval-completion', taskId: 'task' },
    summary: { title: 'Permission prompt', detail: null, reason: null },
    allowedActions: []
  })
  const reports = vi.fn(() => [approval])
  const presented: string[] = []
  const detach = subscribeWorkerApprovals(
    {
      mailboxes: () => ['run:receipt'],
      approvals: reports,
      workers: () =>
        db.listSessionDispatchesForPresentation(now).map(({ dispatch }) => ({
          partyKey: dispatch.id,
          role: 'worker',
          label: 'Worker',
          agentKind: 'codex',
          status: dispatch.status,
          approvals: [{ approval, at: new Date(now).toISOString() }]
        })),
      watch: db.crewChanges.subscribe
    },
    (frame) => {
      if (frame.type === 'approval') {
        presented.push(frame.entry.worker.partyKey)
      }
    }
  )
  try {
    expect(presented).toEqual([])
    workers[0].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(presented).toEqual(['approval-completion'])
    expect(reports).toHaveBeenCalledTimes(1)
  } finally {
    detach()
  }
})

it('reads the first transactional completion after commit without an event from the writer', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  const workers = controlReader()
  completedDispatch(now - 86_400_000, 'first-transaction')
  db.db.exec('BEGIN')
  db.db
    .prepare("UPDATE dispatch_contexts SET completed_at = ? WHERE id = 'first-transaction'")
    .run(new Date(now).toISOString())
  expect(db.listSessionDispatchesForPresentation(now)).toEqual([])
  await vi.advanceTimersByTimeAsync(500)
  expect(workers).toHaveLength(0)
  db.db.exec('COMMIT')
  await vi.advanceTimersByTimeAsync(1)
  workers[0].capture()()
  await vi.advanceTimersByTimeAsync(0)
  expect(db.listSessionDispatchesForPresentation(now).map(({ dispatch }) => dispatch.id)).toEqual([
    'first-transaction'
  ])
})

it('caps reader restarts under continuous demand and probes for recovery after cooldown', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'backoff-recovery')
  let available = false
  let attempts = 0
  const workers = controlReader(() => {
    attempts++
    if (!available) {
      throw new Error('Reader unavailable')
    }
    return new ControlledReader()
  })
  const read = () => db.listSessionDispatchesForPresentation(now)
  expect(read()).toEqual([])
  for (let second = 0; second < 5 * 60; second++) {
    await vi.advanceTimersByTimeAsync(1_000)
    expect(read()).toEqual([])
  }
  expect(attempts).toBe(4)
  for (let second = 0; second < 5 * 60; second++) {
    await vi.advanceTimersByTimeAsync(1_000)
    expect(read()).toEqual([])
  }
  expect(attempts).toBe(5)
  available = true
  await vi.advanceTimersByTimeAsync(21_000)
  expect(read()).toEqual([])
  expect(attempts).toBe(6)
  workers[0].capture()()
  await vi.advanceTimersByTimeAsync(0)
  expect(read().map(({ dispatch }) => dispatch.id)).toEqual(['backoff-recovery'])
})

it('replays a local completion acknowledged before a transactional preview', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'seed')
  const workers = controlReader()
  const read = () => db.listSessionDispatchesForPresentation(now).map(({ dispatch }) => dispatch.id)
  read()
  const deliver = workers[0].capture()
  burstCompletions(now, 0, 1)
  expect(read()).toEqual(['burst-0'])
  deliver()
  await vi.advanceTimersByTimeAsync(0)
  db.db.exec('BEGIN')
  try {
    expect(read()).toEqual(['seed', 'burst-0'])
  } finally {
    db.db.exec('ROLLBACK')
  }
})

it('publishes rows at the rewound clock after a response from the previous clock sequence', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'rewind')
  const workers = controlReader()
  const read = (time: number) =>
    db.listSessionDispatchesForPresentation(time).map(({ dispatch }) => dispatch.id)
  read(now)
  workers[0].capture()()
  await vi.advanceTimersByTimeAsync(0)
  expect(read(now)).toEqual(['rewind'])

  const writer = new Database(path)
  try {
    writer.prepare("UPDATE dispatch_contexts SET status = 'failed' WHERE id = 'rewind'").run()
    expect(read(now + AGENT_STATUS_STALE_AFTER_MS + 100)).toEqual([])
    const stale = workers[0].capture()
    expect(read(now + 100)).toEqual([])
    stale()
    await vi.advanceTimersByTimeAsync(1)
    workers[0].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(read(now + 100)).toEqual(['rewind'])
  } finally {
    writer.close()
  }
})

it('probes once while idle after the cap and recovers on a subsequent write wake', async () => {
  vi.useFakeTimers()
  completedDispatch(Date.now(), 'idle-recovery')
  let available = false
  let attempts = 0
  const workers = controlReader(() => {
    attempts++
    if (!available) {
      throw new Error('Reader unavailable')
    }
    return new ControlledReader()
  })
  const paired = watchPairedCompletions()
  try {
    await vi.advanceTimersByTimeAsync(321_000)
    expect(attempts).toBe(5)
    available = true
    await vi.advanceTimersByTimeAsync(300_000)
    expect(attempts).toBe(5)
    db.crewChanges.notify(new Set(['assignments']))
    await vi.advanceTimersByTimeAsync(1)
    workers[0].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(paired.ids()).toEqual(['idle-recovery'])
  } finally {
    paired.detach()
  }
})

it('keeps the last completion until its newer eligible replacement is available', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  completedDispatch(now, 'seed')
  const workers = controlReader()
  const read = () => db.listSessionDispatchesForPresentation(now).map(({ dispatch }) => dispatch.id)
  read()
  workers[0].capture()()
  await vi.advanceTimersByTimeAsync(0)
  expect(read()).toEqual(['seed'])

  const writer = new Database(path)
  try {
    const insert = writer.prepare(`INSERT INTO dispatch_contexts
      (id, run_id, task_id, assignee_orca_session_id, assignee_handle, status, completed_at, created_at)
      SELECT ?, run_id, task_id, assignee_orca_session_id, 'replacement-handle', 'completed', ?, created_at
      FROM dispatch_contexts WHERE id = 'seed'`)
    insert.run('replacement', new Date(now).toISOString())
    expect(read()).toEqual(['seed'])
    expect(
      orchestrationProjectionFacts(db, now)
        ?.view.listSessionDispatchesForPresentation(now)
        .map(({ dispatch }) => dispatch.id)
    ).toEqual(['seed'])
    workers[0].capture()()
    await vi.advanceTimersByTimeAsync(0)
    expect(read()).toEqual(['replacement'])
    expect(
      orchestrationProjectionFacts(db, now)
        ?.view.listSessionDispatchesForPresentation(now)
        .map(({ dispatch }) => dispatch.id)
    ).toEqual(['replacement'])
    insert.run('expired', new Date(now - AGENT_STATUS_STALE_AFTER_MS - 1).toISOString())
    expect(read()).toEqual([])
    expect(
      orchestrationProjectionFacts(db, now)?.view.listSessionDispatchesForPresentation(now)
    ).toEqual([])
  } finally {
    writer.close()
  }
})
