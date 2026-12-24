import { afterEach, beforeEach, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  structuredWorkerOwesWork,
  structuredWorkerPaused
} from '../../terminal-authority/structured-sessions/structured-worker-custody'
import '../../db/dispatch-row-writer'
import { readCoordinatorMailSnapshot } from '../../db/messages/dispatch-read-mail'
import {
  declarePersistentWorkerIdle,
  markPersistentWorker
} from '../../db/worker-presence/persistent-worker-store'
import { observeWorker, reconsiderWorkerRest, type WorkerRest } from './worker-presence-report'

let db: OrchestrationDb
let dispatchId: string
let turn: number

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'long objective',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const task = db.createTask({ spec: 'ongoing area', runId: run.id })
  dispatchId = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_worker',
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER
  }).id
  turn = 0
})

afterEach(() => db.close())

/** One whole turn; true when the coordinator was told about how it ended. */
function runTurn(
  options: {
    declare?: boolean
    reason?: WorkerRest['reason']
    mailAfter?: boolean
    /** An older message left unread at the declaration is read after it. */
    olderMailAfter?: boolean
    replayWorking?: boolean
    quiet?: boolean
    /** Neither the turn's start edge nor its start time was seen. */
    unseenStart?: boolean
    /** The rest carries no coordinator mail watermark, as when background work ends. */
    noMailWatermark?: boolean
    /** The finish is held back while the worker waits for mail. */
    held?: boolean
  } = {}
): boolean {
  const deps = {
    getDb: () => db,
    isWaitingForMail: () => options.held === true,
    notify: () => {}
  }
  const target = { kind: 'local' as const, dispatch: db.getDispatchContextById(dispatchId)! }
  turn += 1
  const turnStartedAt = turn * 1_000
  if (!options.unseenStart) {
    observeWorker(db, target, { presence: 'working', newTurn: true }, deps)
  }
  const send = () =>
    db.insertMessage({
      from: 'term_coordinator',
      to: `dispatch:${dispatchId}`,
      subject: 'follow-up',
      type: 'status'
    })
  const take = (id: string) => db.db.prepare('UPDATE messages SET read = 1 WHERE id = ?').run(id)
  const older = options.olderMailAfter ? send() : undefined
  if (older) {
    take(send().id)
  }
  if (options.declare) {
    declarePersistentWorkerIdle(db, dispatchId, turnStartedAt + 1)
  }
  if (options.replayWorking) {
    observeWorker(db, target, { presence: 'working' }, deps)
  }
  if (older) {
    take(older.id)
  }
  if (options.mailAfter) {
    take(send().id)
  }
  return observeWorker(
    db,
    target,
    {
      presence: 'at-rest',
      fence: `turn-${turn}`,
      legacyStopKey: `turn-${turn}`,
      ...(options.quiet ? { unreported: true as const } : {}),
      rest: {
        from: 'term_worker',
        reason: options.reason ?? 'finished',
        lastOutput: undefined,
        turnStartedAt: options.unseenStart ? undefined : turnStartedAt,
        ...(options.noMailWatermark ? {} : readCoordinatorMailSnapshot(db, dispatchId))
      }
    },
    deps
  )
}

it('stays quiet only for the turn a persistent worker declared as a pause', () => {
  markPersistentWorker(db, dispatchId)
  expect(runTurn({ declare: true })).toBe(false)
  expect(runTurn({ declare: true, replayWorking: true })).toBe(false)
  expect(runTurn()).toBe(true)
  expect(runTurn({ declare: true, reason: 'errored' })).toBe(true)
  expect(runTurn({ declare: true, mailAfter: true })).toBe(true)
  expect(runTurn({ declare: true, mailAfter: true, noMailWatermark: true })).toBe(true)
  expect(runTurn({ declare: true, olderMailAfter: true })).toBe(true)
  expect(db.getDispatchContextById(dispatchId)?.id).toBe(dispatchId)
})

it('does not let a later turn inherit a declaration when its start was never seen', () => {
  markPersistentWorker(db, dispatchId)
  expect(runTurn({ declare: true })).toBe(false)
  expect(runTurn({ unseenStart: true })).toBe(true)
})

it('uses the declaration up on a quiet rest', () => {
  markPersistentWorker(db, dispatchId)
  expect(runTurn({ declare: true, reason: 'errored', quiet: true })).toBe(false)
  expect(runTurn({ unseenStart: true })).toBe(true)
})

it('does not spend a declaration on a finish held from an earlier turn', () => {
  markPersistentWorker(db, dispatchId)
  expect(runTurn({ held: true })).toBe(false)
  declarePersistentWorkerIdle(db, dispatchId)
  const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
  expect(reconsiderWorkerRest(db, dispatchId, deps)).toBe(true)
})

it('keeps one-shot workers reporting, since they cannot declare a pause', () => {
  expect(declarePersistentWorkerIdle(db, dispatchId)).toBe(false)
  expect(runTurn({ declare: true })).toBe(true)
})

it('lets a chat worker process stop only while its pause holds', () => {
  markPersistentWorker(db, dispatchId)
  db.db
    .prepare('UPDATE dispatch_contexts SET process_incarnation = ? WHERE id = ?')
    .run('structured:sess_worker', dispatchId)
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id,
         terminal_handle, pane_key, process_incarnation, host_scope, ownership_state, release_state)
       VALUES ('res', ?, ?, 'term_worker', 'tab:leaf', 'structured:sess_worker',
         '{"kind":"local","hostId":"local"}', 'owned', 'not_requested')`
    )
    .run(dispatchId, dispatchId)
  const record: Parameters<typeof structuredWorkerPaused>[1] = {
    sessionId: 'sess_worker',
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'ws',
      wslDistro: null,
      workspaceKind: 'git-worktree'
    }
  }
  const paused = () => structuredWorkerPaused(db, record)
  runTurn({ declare: true })
  expect(paused()).toBe(true)
  // The task stays owed, so the chat cannot be deleted or switched away under it.
  expect(structuredWorkerOwesWork(db, record)).toBe(true)
  runTurn()
  expect(paused()).toBe(false)
  runTurn({ declare: true, mailAfter: true })
  expect(paused()).toBe(false)
  runTurn({ declare: true, reason: 'errored', quiet: true })
  expect(paused()).toBe(false)
  // Declared after its rest was already decided: that rest was never accepted as a pause.
  runTurn()
  declarePersistentWorkerIdle(db, dispatchId)
  expect(paused()).toBe(false)
})
