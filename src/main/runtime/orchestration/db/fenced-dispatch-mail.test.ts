import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from './orchestration-db'
import { SCHEMA_VERSION } from './contract-constants'
import {
  currentFencedDispatchRecipient,
  enqueueFencedDispatchMail,
  type FencedDispatchRecipient
} from './messages/fenced-dispatch-mail'
const PROCESS = {
  handle: 'term_worker',
  paneKey: 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  processIncarnation: 'runtime:pty-a:1',
  launchTokenHash: 'test-launch-commitment'
}
const REPLACEMENT = { ...PROCESS, processIncarnation: 'runtime:pty-a:2' }
const ACTOR = { issuer: 'test-issuer', subject: 'alfredo-test-subject', label: 'Alfredo' }
const BODY = 'Unicode: проверка\nStill the same message.'

describe('native protected submission', () => {
  let db: OrchestrationDb
  let recipient: FencedDispatchRecipient
  let directory: string
  let dbPath: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'orca-exact-mail-'))
    dbPath = join(directory, 'orchestration.sqlite3')
    db = new OrchestrationDb(dbPath)
    const run = db.createRun({
      objective: 'exact mailbox fixture',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'exact mailbox fixture' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 2,
      taskId: task.id,
      startOptions: {}
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      ...PROCESS,
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: []
    })
    db.markWorkerDispatchReady(dispatch.id)
    const snapshot = currentFencedDispatchRecipient(
      db,
      { runId: dispatch.run_id, dispatchId: dispatch.id },
      PROCESS
    )
    if (!snapshot) {
      throw new Error('Fixture must have a ready local recipient.')
    }
    recipient = snapshot
  })

  afterEach(() => {
    db?.close()
    rmSync(directory, { recursive: true, force: true })
  })

  function enqueue(operationId = 'operation-1', body = BODY, live = PROCESS) {
    return enqueueFencedDispatchMail(db, { operationId, body, recipient, actor: ACTOR }, () => live)
  }
  it('persists exact replay across restart and hides the body from ordinary reads', () => {
    const receipt = enqueue()
    expect(db.getMessageById(receipt.messageId)).toMatchObject({
      body: '',
      delivery_contract: 'audit_only'
    })
    expect(db.getUnreadMessages(`dispatch:${recipient.dispatchId}`)).toEqual([])
    expect(db.getAllMessagesForHandle(`dispatch:${recipient.dispatchId}`)).toEqual([])
    expect(db.getUndeliveredUnreadMailboxHandles()).toEqual([])
    db.close()
    db = new OrchestrationDb(dbPath)
    expect(enqueue()).toEqual({ messageId: receipt.messageId, replayed: true })
    expect(() => enqueue('operation-1', 'changed')).toThrow(
      expect.objectContaining({ code: 'request_mismatch' })
    )
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM fenced_dispatch_mail').get()?.n).toBe(1)
  })
  it('requires independent current live-process evidence', () => {
    expect(() => enqueue('replacement', BODY, REPLACEMENT)).toThrow(
      expect.objectContaining({ code: 'consumer_fenced' })
    )
    expect(() =>
      enqueueFencedDispatchMail(
        db,
        { operationId: 'missing', body: BODY, recipient, actor: ACTOR },
        () => undefined
      )
    ).toThrow()
  })
  it.each(['runs', 'dispatch_contexts'])('fences changed %s generation', (table) => {
    db.db.prepare(`UPDATE ${table} SET consumer_generation = consumer_generation + 1`).run()
    expect(() => enqueue()).toThrow(expect.objectContaining({ code: 'consumer_fenced' }))
  })
  it.each([
    null,
    '{}',
    '{"kind":"local","hostId":"elsewhere"}',
    '{"kind":"remote","hostId":"local"}'
  ])('rejects nonlocal host %s', (host) => {
    db.db
      .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
      .run(host, recipient.dispatchId)
    expect(() => enqueue()).toThrow()
  })
  it('rejects revoked authority', () => {
    db.db
      .prepare("UPDATE dispatch_contexts SET capability_revoked_at = datetime('now') WHERE id = ?")
      .run(recipient.dispatchId)
    expect(() => enqueue()).toThrow()
  })
  it('rolls back the audit record if protected storage fails', () => {
    db.db.exec(
      "CREATE TRIGGER fail_submission BEFORE INSERT ON fenced_dispatch_mail BEGIN SELECT RAISE(ABORT, 'test failure'); END"
    )
    expect(() => enqueue()).toThrow('test failure')
    expect(
      db.db
        .prepare("SELECT COUNT(*) AS n FROM messages WHERE from_handle = 'fenced-dispatch-mail'")
        .get()?.n
    ).toBe(0)
  })
  it('migrates an existing v51 profile without discarding its data', () => {
    db.db.exec('DROP TABLE fenced_dispatch_mail; PRAGMA user_version = 51')
    db.close()
    db = new OrchestrationDb(dbPath)
    expect(enqueue().replayed).toBe(false)
    expect(db.db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
  })
  it.each(['issuer', 'subject', 'label'])('rejects changed actor %s on replay', (field) => {
    enqueue()
    expect(() =>
      enqueueFencedDispatchMail(
        db,
        {
          operationId: 'operation-1',
          body: BODY,
          recipient,
          actor: { ...ACTOR, [field]: 'changed' }
        },
        () => PROCESS
      )
    ).toThrow(expect.objectContaining({ code: 'request_mismatch' }))
  })
  it('reports a prior commit after revocation without enqueuing again', () => {
    const receipt = enqueue()
    db.db
      .prepare("UPDATE dispatch_contexts SET capability_revoked_at = datetime('now') WHERE id = ?")
      .run(recipient.dispatchId)
    expect(enqueue()).toEqual({ messageId: receipt.messageId, replayed: true })
    expect(() => enqueue('new-operation')).toThrow()
  })
  it.each([true, false])(
    'rejects remote placements including unbound reservations (%s)',
    (bound) => {
      const dispatch = db.getDispatchContextById(recipient.dispatchId)!
      db.db
        .prepare(`INSERT INTO remote_placements
      (task_id, run_id, environment_id, conversation_id, state, request_key, prior_task_status, dispatch_id)
      VALUES (?, ?, 'remote', 'conversation', 'reserved', 'request', 'pending', ?)`)
        .run(dispatch.task_id, recipient.runId, bound ? recipient.dispatchId : null)
      expect(() => enqueue()).toThrow(expect.objectContaining({ code: 'consumer_fenced' }))
    }
  )
  it('rejects remote-owned dispatch observations', () => {
    db.db
      .prepare(`INSERT INTO remote_dispatches
      (dispatch_id, conversation_id, run_id, environment_id, task_id)
      VALUES (?, 'conversation', ?, 'remote', 'task')`)
      .run(recipient.dispatchId, recipient.runId)
    expect(() => enqueue()).toThrow()
  })
  it('rejects a changed recipient on operation replay', () => {
    enqueue()
    expect(() =>
      enqueueFencedDispatchMail(
        db,
        {
          operationId: 'operation-1',
          body: BODY,
          actor: ACTOR,
          recipient: { ...recipient, runGeneration: recipient.runGeneration + 1 }
        },
        () => PROCESS
      )
    ).toThrow(expect.objectContaining({ code: 'request_mismatch' }))
  })
})
