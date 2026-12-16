import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { mintStructuredWorkerHandle } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { OrchestrationDb } from '../orchestration-db'

it('adds the worker-mail cutoff on open and commits its advance with the message', () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-worker-mail-cutoff-'))
  const filename = join(folder, 'orchestration.db')
  let db = new OrchestrationDb(filename)
  try {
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
    db.db.exec('ALTER TABLE dispatch_contexts DROP COLUMN latest_worker_mail_sequence')
    db.close()
    db = new OrchestrationDb(filename)
    const cutoff = () =>
      db.db
        .prepare('SELECT latest_worker_mail_sequence FROM dispatch_contexts WHERE id = ?')
        .get(dispatch.id)?.latest_worker_mail_sequence
    expect(cutoff()).toBeNull()
    const mail = {
      from: mintStructuredWorkerHandle(),
      to: `run:${run.id}`,
      runId: run.id,
      senderDispatchId: dispatch.id,
      subject: 'Review update'
    }
    const first = db.insertMessage(mail)
    expect(cutoff()).toBe(first.sequence)
    db.db.exec(`CREATE TEMP TRIGGER fail_worker_mail_cutoff
      BEFORE UPDATE OF latest_worker_mail_sequence ON dispatch_contexts
      BEGIN SELECT RAISE(ABORT, 'cutoff write failed'); END`)
    expect(() => db.insertMessage({ ...mail, id: 'msg_cutoff_failed' })).toThrow(
      'cutoff write failed'
    )
    expect(db.getMessageById('msg_cutoff_failed')).toBeUndefined()
    expect(cutoff()).toBe(first.sequence)
    db.close()
    db = new OrchestrationDb(filename)
    expect(cutoff()).toBe(first.sequence)
  } finally {
    db.close()
    rmSync(folder, { recursive: true, force: true })
  }
})
