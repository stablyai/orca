// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { COORDINATOR_HOLDS } from './worker-ask-holds'
import { TAKERS_LINKED_TO_SQL } from '../../../../orchestration/mailbox/questions/question-taker-links'

function setup(status = 'dispatched') {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE runs (id TEXT, coordinator_handle TEXT, coordinator_orca_session_id TEXT,
      coordinator_orca_session_id_generation INTEGER, consumer_generation INTEGER);
    CREATE TABLE question_threads (message_id TEXT, run_id TEXT, dispatch_id TEXT);
    CREATE TABLE messages (id TEXT, from_handle TEXT, to_handle TEXT, type TEXT,
      thread_id TEXT, run_id TEXT);
    CREATE TABLE dispatch_contexts (id TEXT, run_id TEXT, assignee_handle TEXT, status TEXT);
    CREATE TABLE federation_relay_items (dispatch_id TEXT, direction TEXT, kind TEXT, payload TEXT);
    CREATE TABLE message_dispatch_provenance (message_id TEXT, dispatch_id TEXT);
  `)
  db.exec("INSERT INTO runs VALUES ('run1', NULL, NULL, 0, 0)")
  db.exec("INSERT INTO dispatch_contexts VALUES ('parent', 'run1', 'structworker_parent', ?)")
  db.prepare("INSERT INTO question_threads VALUES ('q1', 'run1', 'child')").run()
  db.prepare("INSERT INTO messages VALUES ('q1', 'dispatch:child', 'dispatch:parent', 'question', 'q1', 'run1')").run()
  db.prepare("INSERT INTO messages VALUES ('hold1', 'structworker_parent', 'dispatch:child', 'handoff', 'q1', 'run1')").run()
  db.prepare("UPDATE dispatch_contexts SET status = ? WHERE id = 'parent'").run(status)
  return db
}

describe('COORDINATOR_HOLDS', () => {
  it('accepts the parent worker hold while its Dispatch is open', () => {
    const db = setup()
    expect(db.prepare(COORDINATOR_HOLDS).get('q1')).toEqual({ 1: 1 })
    db.close()
  })

  it('does not accept the parent worker hold after its Dispatch ends', () => {
    const db = setup('completed')
    expect(db.prepare(COORDINATOR_HOLDS).get('q1')).toBeUndefined()
    db.close()
  })

  it('accepts a hold after the parent handle is rebound using message provenance', () => {
    const db = setup()
    db.exec("UPDATE dispatch_contexts SET assignee_handle = 'structworker_rebound' WHERE id = 'parent'")
    db.exec("INSERT INTO message_dispatch_provenance VALUES ('hold1', 'parent')")
    expect(db.prepare(COORDINATOR_HOLDS).get('q1')).toEqual({ 1: 1 })
    db.close()
  })
})

describe('TAKERS_LINKED_TO_SQL', () => {
  it('links a parent Dispatch to the question its worker took before hand-back', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(`
      CREATE TABLE dispatch_contexts (id TEXT, creator_dispatch_id TEXT, for_message_id TEXT,
        assignee_handle TEXT, assignee_orca_session_id TEXT);
      CREATE TABLE bot_requests (message_id TEXT, awaiting INTEGER, taken_by TEXT);
      CREATE TABLE question_threads (message_id TEXT, awaiting INTEGER, taken_by TEXT);
      CREATE TABLE remote_owned_questions (message_id TEXT, awaiting INTEGER, taken_by TEXT);
      CREATE TABLE messages (id TEXT, to_handle TEXT, thread_id TEXT);
      CREATE TABLE message_dispatch_provenance (message_id TEXT, dispatch_id TEXT);
    `)
    db.exec("INSERT INTO dispatch_contexts VALUES ('parent', NULL, NULL, 'structworker_parent', NULL)")
    db.exec("INSERT INTO question_threads VALUES ('q1', 1, 'terminal:structworker_parent')")
    db.exec("INSERT INTO messages VALUES ('q1', 'run:run1', 'q1')")
    const rows = db.prepare(TAKERS_LINKED_TO_SQL).all('parent', null) as { taken_by: string }[]
    expect(rows.map((row) => row.taken_by)).toEqual(['terminal:structworker_parent'])
    db.close()
  })

  it('links through message provenance after the parent handle is rebound', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(`
      CREATE TABLE dispatch_contexts (id TEXT, creator_dispatch_id TEXT, for_message_id TEXT,
        assignee_handle TEXT, assignee_orca_session_id TEXT);
      CREATE TABLE bot_requests (message_id TEXT, awaiting INTEGER, taken_by TEXT);
      CREATE TABLE question_threads (message_id TEXT, awaiting INTEGER, taken_by TEXT);
      CREATE TABLE remote_owned_questions (message_id TEXT, awaiting INTEGER, taken_by TEXT);
      CREATE TABLE messages (id TEXT, to_handle TEXT, thread_id TEXT);
      CREATE TABLE message_dispatch_provenance (message_id TEXT, dispatch_id TEXT);
    `)
    db.exec("INSERT INTO dispatch_contexts VALUES ('parent', NULL, NULL, 'structworker_rebound', NULL)")
    db.exec("INSERT INTO question_threads VALUES ('q1', 1, 'terminal:structworker_old')")
    db.exec("INSERT INTO messages VALUES ('q1', 'run:run1', 'q1')")
    db.exec("INSERT INTO messages VALUES ('hold1', 'dispatch:child', 'q1')")
    db.exec("INSERT INTO message_dispatch_provenance VALUES ('hold1', 'parent')")
    const rows = db.prepare(TAKERS_LINKED_TO_SQL).all('parent', null) as { taken_by: string }[]
    expect(rows.map((row) => row.taken_by)).toEqual(['terminal:structworker_old'])
    db.close()
  })
})
