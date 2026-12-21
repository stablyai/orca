import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { formatDispatchInspection } from '../../../../../../../shared/orchestration/orchestration-dispatch-inspection'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { DISPATCH_CIRCUIT_BREAK_FAILURES } from '../../../../../orchestration/db/dispatch-context/dispatch-circuit-breaker'
import { subscribeWorkerDock } from '../../../../../orchestration/dock/worker-dock-stream'
import { createOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { projectWorkerFleet } from './worker-list-projection'
import { exposeWorkerTerminalResource } from '../release/worker-terminal-resource-presentation'

const NOW = Date.parse('2026-11-24T12:00:00Z')
const dispatchInspection = z.object({
  dispatch: z.object({ id: z.string(), task_id: z.string(), status: z.string() }).nullable(),
  taskStatus: z.string().optional(),
  next: z.string().optional()
})
let db: OrchestrationDb
const harness = createOrchestrationRpcHarness()
let ctx: ReturnType<typeof harness.setup>['ctx']
beforeEach(() => {
  ;({ db, ctx } = harness.setup())
})
afterEach(() => harness.cleanup())

function settledWorker(followUpOf?: string): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    followUpOf,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare(
      "UPDATE dispatch_contexts SET status = 'completed', process_incarnation = 'proc_1' WHERE id = ?"
    )
    .run(dispatch.id)
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?")
    .run(dispatch.id)
  return dispatch.id
}

/** A predecessor whose one terminal row its follow-up took over, as the transfer writes it. */
function handedOnPair(releaseState: string) {
  const predecessor = settledWorker()
  const followUp = settledWorker(predecessor)
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle,
          process_incarnation, ownership_state, release_state)
       VALUES ('res_1', ?, ?, ?, 'term_1', 'proc_1', 'owned', ?)`
    )
    .run(predecessor, followUp, JSON.stringify([predecessor]), releaseState)
  return { predecessor, followUp }
}

function project(
  dispatchId: string,
  observeSession?: Parameters<typeof projectWorkerFleet>[0]['observeSession']
) {
  const rows = db.listWorkerTerminalResources({ dispatchIds: [dispatchId], limit: 1 })
  return projectWorkerFleet({
    rows,
    attentionFacts: db.getWorkerAttentionFactsForDispatches([dispatchId], NOW),
    statuses: [],
    observeSession,
    limit: 1,
    now: NOW
  }).workers[0]
}

it('reconciles verified work published from the original chat without another dispatch', async () => {
  const session = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
  const { id: taskId } = db.createTask({ spec: 'Publish a change' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: session },
    maxDepth: 10,
    taskId,
    startOptions: { agent: 'codex' }
  })
  const dispatchId = dispatch.id
  db.settleWorkerReport({ taskId, dispatchId, outcome: 'failed', result: 'Publication failed' })

  vi.useFakeTimers()
  let current: string[] = []
  const unsubscribe = subscribeWorkerDock(
    db,
    `orca_session_id:${session}`,
    (snapshot) => {
      current = snapshot.identities.map((row) => row.dispatchId)
    },
    undefined,
    true,
    true
  )
  try {
    expect(current).toEqual([dispatchId])
    const readLiveChat = () => ({ status: 'live' as const })
    expect(project(dispatchId, readLiveChat)).toMatchObject({
      outcome: 'failed',
      attention: { categories: ['failure'], requiresAction: true },
      nextAction: { kind: 'inspect', argv: ['orchestration', 'dispatch-show', '--task', taskId] }
    })
    const inspected = await harness.call('orchestration.dispatchShow', { task: taskId }, ctx)
    expect(inspected).toMatchObject({
      dispatch: { id: dispatchId, status: 'failed' },
      taskStatus: 'failed'
    })
    const output = formatDispatchInspection(dispatchInspection.parse(inspected))
    expect(output).toContain('taskStatus=failed')
    expect(output).toContain(`task-update with --id ${taskId}, --status completed`)
    expect(output).toContain('orca orchestration request-show --request')

    await harness.call(
      'orchestration.taskUpdate',
      {
        id: taskId,
        status: 'completed',
        result:
          'Verified the published change from the original chat at https://example.invalid/pull/42'
      },
      ctx
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(current).toEqual([])
    expect(project(dispatchId)).toMatchObject({
      outcome: 'failed',
      attention: { categories: ['historical_failure'], requiresAction: false },
      nextAction: { kind: 'none', argv: [] }
    })
    expect(await harness.call('orchestration.dispatchShow', { task: taskId }, ctx)).toMatchObject({
      dispatch: { id: dispatchId, status: 'failed' },
      taskStatus: 'completed',
      next: undefined
    })
    expect(db.listWorkerTerminalResources({ limit: 10 }).map((row) => row.dispatchId)).toEqual([
      dispatchId
    ])
  } finally {
    unsubscribe()
    vi.useRealTimers()
  }
})

it('inspects a circuit-broken failure without offering another attempt', async () => {
  const { id: taskId } = db.createTask({ spec: 'Publish a change' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare('UPDATE dispatch_contexts SET failure_count = ? WHERE id = ?')
    .run(DISPATCH_CIRCUIT_BREAK_FAILURES - 1, dispatch.id)
  db.failWorkerStart(dispatch.id, 'launch', 'Could not start worker')

  expect(project(dispatch.id)).toMatchObject({
    outcome: 'failed',
    attention: { requiresAction: true },
    nextAction: { kind: 'inspect', argv: ['orchestration', 'dispatch-show', '--task', taskId] }
  })
  const inspected = await harness.call('orchestration.dispatchShow', { task: taskId }, ctx)
  expect(inspected).toMatchObject({
    dispatch: { id: dispatch.id, status: 'circuit_broken' },
    taskStatus: 'failed'
  })
  const output = formatDispatchInspection(dispatchInspection.parse(inspected))
  expect(output).toContain(`task-update with --id ${taskId}, --status completed`)
  expect(output).toContain('report the blocker to the user')
  expect(output).not.toContain('use the follow-up action')
})

it('keeps the prior failure as history when a linked follow-up fails in turn', async () => {
  const predecessor = settledWorker()
  const followUp = settledWorker(predecessor)
  for (const dispatchId of [predecessor, followUp]) {
    db.db.prepare("UPDATE dispatch_contexts SET status = 'failed' WHERE id = ?").run(dispatchId)
    db.db
      .prepare("UPDATE worker_dispatches SET state = 'failed' WHERE dispatch_id = ?")
      .run(dispatchId)
    const taskId = db.getDispatchContextById(dispatchId)!.task_id
    db.updateTaskStatus(taskId, 'failed', 'The worker reported a failure')
  }

  expect(project(predecessor)).toMatchObject({
    outcome: 'failed',
    attention: { categories: ['historical_failure'], requiresAction: false }
  })
  expect(project(followUp)).toMatchObject({
    outcome: 'failed',
    attention: { requiresAction: true }
  })
  const predecessorTask = db.getDispatchContextById(predecessor)!.task_id
  expect(
    await harness.call('orchestration.dispatchShow', { task: predecessorTask }, ctx)
  ).toMatchObject({
    taskStatus: 'failed',
    next: undefined
  })
})

describe('a settled worker whose terminal went to its follow-up', () => {
  it('reads as handed on to that follow-up, needing no action', () => {
    const { predecessor, followUp } = handedOnPair('not_requested')
    const worker = project(predecessor)
    expect(worker.liveness).toEqual({ verdict: 'unverifiable', reason: 'handed_on' })
    expect(worker.resource).toMatchObject({
      state: 'transferred',
      id: 'res_1',
      ownerDispatchId: followUp
    })
    expect(worker.attention.requiresAction).toBe(false)
    expect(worker.nextAction.kind).toBe('none')
  })

  it('reads as exited once the follow-up released the shared terminal', () => {
    const { predecessor } = handedOnPair('released')
    const worker = project(predecessor)
    expect(worker.liveness).toEqual({ verdict: 'exited', source: 'resource_release' })
    expect(worker.attention.requiresAction).toBe(false)
  })

  it('exposes the ordered earlier owners on the shared terminal', () => {
    const { predecessor } = handedOnPair('not_requested')
    const resource = db.getWorkerTerminalResourceFormerlyOwnedBy(predecessor)!
    expect(exposeWorkerTerminalResource(resource).priorOwnerDispatchIds).toEqual([predecessor])
  })
})
