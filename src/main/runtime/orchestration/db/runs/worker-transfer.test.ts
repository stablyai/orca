import { afterEach, describe, expect, it } from 'vitest'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../orchestration-db'
import { dispatchReportMailbox } from '../../workers/reports/dispatch-report-mailbox'
import { transferWorker } from './worker-transfer'

const SOURCE = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b01')
const DESTINATION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b02')

let db: OrchestrationDb
afterEach(() => db.close())

function runOf(session: OrcaSessionId) {
  return db.createRun({
    objective: 'work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: session
  })
}

function workerIn(runId: string, handle: string, deps?: string[]) {
  const task = db.createTask({ runId, spec: handle, deps })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: handle,
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  return { task, dispatch }
}

const message = (id: string) => db.getMessageById(id)

describe('transferring one worker to another chat', () => {
  it('moves that worker’s reports and open questions, and nothing else', () => {
    db = new OrchestrationDb(':memory:')
    const source = runOf(SOURCE)
    const destination = runOf(DESTINATION)
    const moving = workerIn(source.id, 'term_moving')
    const staying = workerIn(source.id, 'term_staying')
    const send = (from: string, type: 'status' | 'question') =>
      db.insertMessage({ runId: source.id, from, to: `run:${source.id}`, subject: type, type })
    const report = send('term_moving', 'status')
    const other = send('term_staying', 'status')
    const question = db.createQuestion({
      runId: source.id,
      dispatchId: moving.dispatch.id,
      askerHandle: 'term_moving',
      question: 'which one?'
    })
    db.db.prepare('UPDATE messages SET read = 1 WHERE id = ?').run(question.message.id)

    const result = transferWorker(db, { dispatchId: moving.dispatch.id, to: DESTINATION })

    expect(result).toMatchObject({
      runId: destination.id,
      dispatchIds: [moving.dispatch.id],
      pendingQuestionIds: [question.message.id]
    })
    expect(db.getTask(moving.task.id)!.run_id).toBe(destination.id)
    expect(db.getDispatchContextById(moving.dispatch.id)).toMatchObject({
      run_id: destination.id,
      creator_orca_session_id: DESTINATION,
      status: 'dispatched'
    })
    expect(dispatchReportMailbox(db, db.getDispatchContextById(moving.dispatch.id)!)).toBe(
      `run:${destination.id}`
    )
    expect(message(report.id)).toMatchObject({ to_handle: `run:${destination.id}`, read: 0 })
    expect(message(question.message.id)).toMatchObject({
      to_handle: `run:${destination.id}`,
      read: 0
    })
    expect(message(other.id)).toMatchObject({ to_handle: `run:${source.id}` })
    expect(db.getDispatchContextById(staying.dispatch.id)!.run_id).toBe(source.id)
    expect(db.getMessageById(report.id)!.from_handle).not.toBe(formatOrcaSessionAddress(SOURCE))
    expect(transferWorker(db, { dispatchId: moving.dispatch.id, to: DESTINATION }).runId).toBe(
      destination.id
    )
  })

  it('takes the helpers the worker started along with it', () => {
    db = new OrchestrationDb(':memory:')
    const source = runOf(SOURCE)
    runOf(DESTINATION)
    const moving = workerIn(source.id, 'term_moving')
    const helperTask = db.createTask({ runId: source.id, spec: 'help' })
    const helper = db.createDispatchContext({
      taskId: helperTask.id,
      assigneeHandle: 'term_helper',
      creator: { kind: 'terminal', handle: 'term_moving' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })

    const result = transferWorker(db, { dispatchId: moving.dispatch.id, to: DESTINATION })

    expect(result.dispatchIds).toEqual([moving.dispatch.id, helper.id])
    // The helper still answers to its worker, not to the new chat.
    expect(db.getDispatchContextById(helper.id)).toMatchObject({
      run_id: result.runId,
      creator_dispatch_id: moving.dispatch.id,
      creator_handle: 'term_moving'
    })
  })

  it('leaves a worker in place when its chat already coordinates it from an older Run', () => {
    db = new OrchestrationDb(':memory:')
    const older = runOf(SOURCE)
    const moving = workerIn(older.id, 'term_moving')
    runOf(SOURCE)

    const result = transferWorker(db, { dispatchId: moving.dispatch.id, to: SOURCE })

    expect(result.runId).toBe(older.id)
    expect(db.getDispatchContextById(moving.dispatch.id)!.run_id).toBe(older.id)
  })

  it('refuses a worker that left the Run its caller was admitted for', () => {
    db = new OrchestrationDb(':memory:')
    const source = runOf(SOURCE)
    const moving = workerIn(source.id, 'term_moving')
    const admitted = runOf(DESTINATION)

    expect(() =>
      transferWorker(db, {
        dispatchId: moving.dispatch.id,
        to: DESTINATION,
        from: { runId: admitted.id, sessionId: DESTINATION }
      })
    ).toThrow(/changed coordinator.*Nothing changed/)

    expect(db.getDispatchContextById(moving.dispatch.id)!.run_id).toBe(source.id)
  })

  it('fences only the unacknowledged batches that lose mail', () => {
    db = new OrchestrationDb(':memory:')
    const source = runOf(SOURCE)
    const moving = workerIn(source.id, 'term_moving')
    workerIn(source.id, 'term_staying')
    const batch = (id: string, from: string) => {
      const mail = db.insertMessage({
        runId: source.id,
        from,
        to: `run:${source.id}`,
        subject: 's',
        type: 'status'
      })
      db.db
        .prepare(
          `INSERT INTO deliveries (id, run_id, mailbox_handle, consumer_generation, message_ids)
           VALUES (?, ?, ?, 1, ?)`
        )
        .run(id, source.id, `run:${source.id}`, JSON.stringify([mail.id]))
    }
    // One outstanding batch per mailbox and generation, so each case is taken in turn.
    batch('delivery_staying', 'term_staying')
    transferWorker(db, { dispatchId: moving.dispatch.id, to: DESTINATION })
    expect(db.getDeliveryRaw('delivery_staying')!.status).toBe('outstanding')

    db.db.prepare(`UPDATE deliveries SET status = 'acknowledged'`).run()
    const next = workerIn(source.id, 'term_next')
    batch('delivery_moving', 'term_next')
    transferWorker(db, { dispatchId: next.dispatch.id, to: DESTINATION })
    expect(db.getDeliveryRaw('delivery_moving')!.status).toBe('fenced')
  })

  it('changes nothing when an unfinished dependency would be split between chats', () => {
    db = new OrchestrationDb(':memory:')
    const source = runOf(SOURCE)
    const moving = workerIn(source.id, 'term_moving')
    db.createTask({ runId: source.id, spec: 'next', deps: [moving.task.id] })

    expect(() => transferWorker(db, { dispatchId: moving.dispatch.id, to: DESTINATION })).toThrow(
      /Nothing changed/
    )

    expect(db.getDispatchContextById(moving.dispatch.id)!.run_id).toBe(source.id)
    // Not even the Run the destination would have needed.
    expect(
      db.runsBoundToCoordinator({
        orcaSessionId: DESTINATION,
        paneKey: null,
        terminalHandle: null
      })
    ).toEqual([])
  })
})
