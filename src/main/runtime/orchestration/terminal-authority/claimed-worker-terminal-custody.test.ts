import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import '../db/contract-constants'
import '../db/messages/mailbox-routing-page'
import '../db/dispatch-row-writer'
import '../db/attempt-outcome-projection'
import { decideWorkerTerminalRelease } from './release/worker-terminal-ownership'
import { WorkerStartParams } from '../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'

const PANE = 'worker-tab:22222222-2222-4222-8222-222222222222'
const HOST = JSON.stringify({ kind: 'local', hostId: 'local' })
let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

function startWorker(ownership: 'created' | 'external' | 'claimed', processIncarnation: string) {
  if (!db) {
    throw new Error('db not open')
  }
  const started = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'Reply PONG',
    taskRunId: 'run_legacy_local',
    startOptions: {}
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: started.dispatch.id,
    handle: 'term_caller_created',
    paneKey: PANE,
    processIncarnation,
    hostScope: HOST,
    worktreeId: '/workspace',
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: ownership
  })
  return db.getWorkerTerminalResourceByOwner(started.dispatch.id)
}

it('gives Orca custody of a caller-created terminal claimed with --owned, once', () => {
  db = new OrchestrationDb(':memory:')
  const first = startWorker('claimed', 'pty:inc-1')!

  expect(first).toMatchObject({ ownership_state: 'owned', retained_reason: null })
  expect(decideWorkerTerminalRelease(first)).toEqual({ action: 'proceed' })

  db.markWorkerDispatchReady(first.origin_dispatch_id)
  db.settleWorkerReport({
    taskId: db.getDispatchContextById(first.origin_dispatch_id)!.task_id,
    dispatchId: first.origin_dispatch_id,
    outcome: 'succeeded',
    result: '{}'
  })

  // A terminal an earlier worker held is not the caller's to hand over again.
  expect(startWorker('claimed', 'pty:inc-2')).toMatchObject({ ownership_state: 'external' })
})

it('refuses --owned without --terminal or with --on', () => {
  const base = { spec: 'Reply PONG', from: 'term_coordinator', ownedTerminal: true as const }

  expect(WorkerStartParams.safeParse(base).success).toBe(false)
  expect(WorkerStartParams.safeParse({ ...base, terminal: 'term_x', on: 'laptop' }).success).toBe(
    false
  )
  expect(WorkerStartParams.safeParse({ ...base, terminal: 'term_x' }).success).toBe(true)
})
