import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { mintStructuredWorkerHandle } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { lastReportWasSameFailure } from '../../workers/turn-stops/chat-request-error-read'
import { presenceReportId } from '../../workers/turn-stops/worker-turn-stop-report'
import { OrchestrationDb } from '../orchestration-db'
import { writeWorkerPresence } from '../worker-presence/worker-presence-store'
import { recordMessageSenderDispatch } from './message-sender-dispatch'
import {
  MAX_WORKER_MAIL_CUTOFF_ENTRIES,
  recordWorkerMailCutoff,
  workerMailCutoff
} from './worker-mail-cutoff'

function quotaWorker(db: OrchestrationDb) {
  const run = db.createRun({
    objective: 'review',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const task = db.createTask({ spec: 'review diff', runId: run.id })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  const from = mintStructuredWorkerHandle()
  const mail = { from, to: `run:${run.id}`, runId: run.id, senderDispatchId: dispatch.id }
  const report = (writer: OrchestrationDb, generation: number, requestId: string) => {
    const sent = writer.insertMessage({
      ...mail,
      id: presenceReportId(dispatch.id, generation),
      subject: 'Quota stopped this turn',
      type: 'escalation',
      payload: JSON.stringify({
        dispatchId: dispatch.id,
        sessionId: 'chat',
        requestId,
        failureKind: 'usageLimitReached'
      })
    })
    writeWorkerPresence(writer, dispatch.id, {
      presence: 'resting',
      generation,
      fence: `request:chat:turn:${requestId}`,
      report: null,
      reportedGeneration: generation,
      reportedMailCount: null
    })
    return sent
  }
  const suppresses = (reader: OrchestrationDb, requestId: string) =>
    lastReportWasSameFailure(reader, dispatch, from, 'usageLimitReached', {
      sessionId: 'chat',
      ids: [requestId]
    })
  return { mail, report, suppresses }
}

it('does not trust a worker-mail cutoff from a rolled-back transaction', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const { mail, report, suppresses } = quotaWorker(db)
    report(db, 1, 'first')
    expect(suppresses(db, 'first')).toBe(true)
    db.db.exec('BEGIN')
    const rolledBack = db.insertMessage({ ...mail, subject: 'Uncommitted reply' })
    db.db.exec('ROLLBACK')
    expect(db.getMessageById(rolledBack.id)).toBeUndefined()
    expect(suppresses(db, 'first')).toBe(false)
  } finally {
    db.close()
  }
})

it('opens a fresh quota cutoff after an older writer adds mail between database opens', () => {
  const folder = mkdtempSync(join(tmpdir(), 'topo-worker-mail-cutoff-'))
  const filename = join(folder, 'orchestration.db')
  let db = new OrchestrationDb(filename)
  try {
    const { mail, report, suppresses } = quotaWorker(db)
    const first = report(db, 1, 'first')
    expect(suppresses(db, 'first')).toBe(true)

    db.close()
    db = new OrchestrationDb(filename)
    // The older writer stamped dispatch provenance and inserted mail without maintaining a cutoff.
    const legacyId = 'msg_legacy_worker_reply'
    recordMessageSenderDispatch(db, legacyId, mail.senderDispatchId)
    db.db
      .prepare(`INSERT INTO messages (id, run_id, from_handle, to_handle, subject)
      VALUES (?, ?, ?, ?, 'Reply from older writer')`)
      .run(legacyId, mail.runId, mail.from, mail.to)

    db.close()
    db = new OrchestrationDb(filename)
    expect(db.getMessageById(legacyId)?.sequence).toBeGreaterThan(first.sequence)
    expect(db.getMessageById(first.id)?.sequence).toBe(first.sequence)
    expect(suppresses(db, 'first')).toBe(false)
    report(db, 2, 'second')
    expect(suppresses(db, 'second')).toBe(true)
  } finally {
    db.close()
    rmSync(folder, { recursive: true, force: true })
  }
})

it('evicts worker receipts as dispatches complete', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const dispatchIds = Array.from({ length: 100 }, () => {
      const worker = quotaWorker(db)
      worker.report(db, 1, 'first')
      return worker.mail.senderDispatchId
    })
    const retained = () => dispatchIds.filter((id) => workerMailCutoff(db, id))
    expect(retained()).toHaveLength(100)
    for (const id of dispatchIds) {
      db.completeDispatch(id)
    }
    expect(retained()).toEqual([])
  } finally {
    db.close()
  }
})

it('also evicts receipts on failure and task reset', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const failed = quotaWorker(db)
    failed.report(db, 1, 'first')
    db.failDispatch(failed.mail.senderDispatchId, 'Provider exited', { workerProcessExited: true })
    expect(workerMailCutoff(db, failed.mail.senderDispatchId)).toBeUndefined()

    const removed = quotaWorker(db)
    const receipt = removed.report(db, 1, 'first')
    expect(workerMailCutoff(db, removed.mail.senderDispatchId)?.id).toBe(receipt.id)
    db.resetTasks()
    expect(workerMailCutoff(db, removed.mail.senderDispatchId)).toBeUndefined()
  } finally {
    db.close()
  }
})

it('bounds retention and lets an evicted quota report through on retry', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const oldest = quotaWorker(db)
    oldest.report(db, 1, 'first')
    expect(oldest.suppresses(db, 'first')).toBe(true)
    const refreshed = quotaWorker(db)
    const receipt = refreshed.report(db, 1, 'first')

    const fillers = Array.from(
      { length: MAX_WORKER_MAIL_CUTOFF_ENTRIES - 2 },
      (_, index) => `dispatch-${index}`
    )
    for (const id of fillers) {
      recordWorkerMailCutoff(db, id, receipt)
    }
    recordWorkerMailCutoff(db, refreshed.mail.senderDispatchId, receipt)
    const overflow = ['overflow-1', 'overflow-2']
    for (const id of overflow) {
      recordWorkerMailCutoff(db, id, receipt)
    }
    const ids = [
      oldest.mail.senderDispatchId,
      refreshed.mail.senderDispatchId,
      ...fillers,
      ...overflow
    ]
    expect(ids.filter((id) => workerMailCutoff(db, id))).toHaveLength(
      MAX_WORKER_MAIL_CUTOFF_ENTRIES
    )
    expect(oldest.suppresses(db, 'first')).toBe(false)
    expect(refreshed.suppresses(db, 'first')).toBe(true)
  } finally {
    db.close()
  }
})
