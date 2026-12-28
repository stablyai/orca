import { afterEach, describe, expect, it } from 'vitest'
import type Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'

const RUN = 'run-88005'
const RUN_MAILBOX = `run:${RUN}`
const WORKER = 'dispatch:worker-1'
const HELPER = 'dispatch:helper-1'
const COORDINATOR_HANDLE = 'pane:coordinator'
const COORDINATOR_SESSION = 'orca_session_id:sess-1'

function openDb(): { db: OrchestrationDb; sqlite: Database.Database } {
  const db = new OrchestrationDb(':memory:')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the only connection is the one OrchestrationDb opened for this test db.
  const sqlite = (db as unknown as { db: Database.Database }).db
  sqlite.exec(`
    INSERT INTO runs (id, objective, coordinator_handle, coordinator_orca_session_id,
      coordinator_orca_session_id_generation, consumer_generation)
    VALUES ('${RUN}', 'test', '${COORDINATOR_HANDLE}', 'sess-1', 0, 0);
    INSERT INTO tasks (id, run_id, spec, status) VALUES ('task-worker', '${RUN}', 's', 'dispatched');
    INSERT INTO tasks (id, run_id, spec, status) VALUES ('task-helper', '${RUN}', 's', 'dispatched');
    INSERT INTO dispatch_contexts (id, run_id, task_id, status, depth)
      VALUES ('worker-1', '${RUN}', 'task-worker', 'completed', 1);
    INSERT INTO dispatch_contexts (id, run_id, task_id, creator_dispatch_id, status, depth)
      VALUES ('helper-1', '${RUN}', 'task-helper', 'worker-1', 'completed', 2);
  `)
  return { db, sqlite }
}

function insertMessage(
  sqlite: Database.Database,
  id: string,
  from: string,
  to: string,
  type = 'status'
): void {
  sqlite
    .prepare(
      `INSERT INTO messages (id, run_id, delivery_contract, from_handle, to_handle, subject, type, read)
       VALUES (?, ?, 'current_delivery', ?, ?, 'subject', ?, 0)`
    )
    .run(id, RUN, from, to, type)
}

function mailboxOf(sqlite: Database.Database, id: string): { to_handle: string; read: number } {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT of two TEXT/INTEGER columns by primary key.
  return sqlite.prepare('SELECT to_handle, read FROM messages WHERE id = ?').get(id) as {
    to_handle: string
    read: number
  }
}

describe('handHelperMailToRun', () => {
  let db: OrchestrationDb | undefined
  let sqlite: Database.Database | undefined

  afterEach(() => {
    db?.close()
    db = undefined
    sqlite = undefined
  })

  it('keeps unread coordinator mail in the worker mailbox so settlement continues the worker', () => {
    ;({ db, sqlite } = openDb())
    insertMessage(sqlite!, 'm-helper-done', HELPER, WORKER, 'worker_done')
    insertMessage(sqlite!, 'm-coord-send', RUN_MAILBOX, WORKER)
    db!.questions.closeQuestionsForDispatch('worker-1')
    expect(mailboxOf(sqlite!, 'm-coord-send')).toEqual({ to_handle: WORKER, read: 0 })
    expect(mailboxOf(sqlite!, 'm-helper-done').to_handle).toBe(RUN_MAILBOX)
  })

  it('keeps a coordinator answer unread in the worker mailbox', () => {
    ;({ db, sqlite } = openDb())
    insertMessage(sqlite!, 'm-coord-answer', RUN_MAILBOX, WORKER)
    sqlite!
      .prepare(
        "UPDATE messages SET thread_id = 'm-q', reply_to = 'm-q' WHERE id = 'm-coord-answer'"
      )
      .run()
    db!.questions.closeQuestionsForDispatch('worker-1')
    expect(mailboxOf(sqlite!, 'm-coord-answer')).toEqual({ to_handle: WORKER, read: 0 })
  })

  it('keeps coordinator mail sent from the current session address', () => {
    ;({ db, sqlite } = openDb())
    insertMessage(sqlite!, 'm-coord-session', COORDINATOR_SESSION, WORKER)
    db!.questions.closeQuestionsForDispatch('worker-1')
    expect(mailboxOf(sqlite!, 'm-coord-session')).toEqual({ to_handle: WORKER, read: 0 })
  })

  it('hands back coordinator mail from a stale session address', () => {
    ;({ db, sqlite } = openDb())
    sqlite!.prepare('UPDATE runs SET consumer_generation = 1 WHERE id = ?').run(RUN)
    insertMessage(sqlite!, 'm-coord-stale', COORDINATOR_SESSION, WORKER)
    db!.questions.closeQuestionsForDispatch('worker-1')
    expect(mailboxOf(sqlite!, 'm-coord-stale').to_handle).toBe(RUN_MAILBOX)
  })

  it('still hands back helper reports from another dispatch', () => {
    ;({ db, sqlite } = openDb())
    insertMessage(sqlite!, 'm-helper-status', HELPER, WORKER)
    db!.questions.closeQuestionsForDispatch('worker-1')
    expect(mailboxOf(sqlite!, 'm-helper-status').to_handle).toBe(RUN_MAILBOX)
  })

  it('hands back mail from no coordinator of this Run', () => {
    ;({ db, sqlite } = openDb())
    insertMessage(sqlite!, 'm-stray', 'dispatch:stranger', WORKER)
    db!.questions.closeQuestionsForDispatch('worker-1')
    expect(mailboxOf(sqlite!, 'm-stray').to_handle).toBe(RUN_MAILBOX)
  })

  it('still hands back a pending helper question, even read', () => {
    ;({ db, sqlite } = openDb())
    insertMessage(sqlite!, 'm-q', HELPER, WORKER, 'question')
    sqlite!.prepare('UPDATE messages SET read = 1 WHERE id = ?').run('m-q')
    sqlite!
      .prepare(
        `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, status)
         VALUES ('m-q', ?, 'worker-1', ?, 'pending')`
      )
      .run(RUN, WORKER)
    db!.questions.closeQuestionsForDispatch('worker-1')
    expect(mailboxOf(sqlite!, 'm-q').to_handle).toBe(RUN_MAILBOX)
  })
})
