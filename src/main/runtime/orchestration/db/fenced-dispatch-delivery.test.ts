import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from './orchestration-db'
import {
  acknowledgeFencedDispatchMail,
  offerFencedDispatchMail
} from './messages/fenced-dispatch-delivery'
import {
  currentFencedDispatchRecipient,
  enqueueFencedDispatchMail,
  type FencedDispatchRecipient
} from './messages/fenced-dispatch-mail'

const ACTOR = { issuer: 'test-issuer', subject: 'alfredo-test', label: 'Alfredo' }
const BODY = 'Привет, нужный получатель.'

describe('protected local Dispatch delivery', () => {
  let directory: string
  let db: OrchestrationDb

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'orca-protected-delivery-'))
    db = new OrchestrationDb(join(directory, 'orchestration.sqlite3'))
  })

  afterEach(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  function makeRecipient(suffix: string): FencedDispatchRecipient {
    const run = db.createRun({
      objective: 'protected delivery',
      coordinatorHandle: `coordinator-${suffix}`,
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'protected delivery' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 2,
      taskId: task.id,
      startOptions: {}
    })
    const process = {
      handle: `worker-${suffix}`,
      paneKey: `tab-${suffix}:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${suffix}`,
      processIncarnation: `process-${suffix}`,
      launchTokenHash: `launch-${suffix}`
    }
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      ...process,
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: `repo-${suffix}::worktree`,
      setupState: 'not_applicable',
      effects: []
    })
    db.markWorkerDispatchReady(dispatch.id)
    const recipient = currentFencedDispatchRecipient(
      db,
      { runId: run.id, dispatchId: dispatch.id },
      process
    )
    if (!recipient) {
      throw new Error('No local test recipient.')
    }
    return recipient
  }

  function enqueue(recipient: FencedDispatchRecipient, id = 'test-operation', body = BODY) {
    return enqueueFencedDispatchMail(
      db,
      { operationId: id, actor: ACTOR, recipient, body },
      () => recipient
    ).messageId
  }

  it('reoffers after restart until the exact recipient acknowledges, and then never reoffers', () => {
    const recipient = makeRecipient('a')
    const messageId = enqueue(recipient)
    const live = () => recipient
    expect(() => acknowledgeFencedDispatchMail(db, recipient, messageId, live)).toThrow(
      expect.objectContaining({ code: 'stale_delivery' })
    )
    expect(offerFencedDispatchMail(db, recipient, live)).toEqual([
      { messageId, body: BODY, actor: ACTOR }
    ])
    db.close()
    db = new OrchestrationDb(join(directory, 'orchestration.sqlite3'))
    expect(offerFencedDispatchMail(db, recipient, live)).toEqual([
      { messageId, body: BODY, actor: ACTOR }
    ])
    expect(acknowledgeFencedDispatchMail(db, recipient, messageId, live)).toEqual({
      messageId,
      duplicate: false
    })
    db.close()
    db = new OrchestrationDb(join(directory, 'orchestration.sqlite3'))
    expect(acknowledgeFencedDispatchMail(db, recipient, messageId, live)).toEqual({
      messageId,
      duplicate: true
    })
    expect(offerFencedDispatchMail(db, recipient, live)).toEqual([])
    expect(db.getMessageById(messageId)).toMatchObject({
      body: '',
      delivery_contract: 'audit_only'
    })
  })

  it('isolates two recipients and does not expose protected text through ordinary delivery', () => {
    const a = makeRecipient('a')
    const b = makeRecipient('b')
    const aId = enqueue(a)
    const bId = enqueue(b, 'other-operation', 'only the second repo')
    expect(
      db.getOrCreateMailboxDelivery({
        runId: a.runId,
        mailboxHandle: `dispatch:${a.dispatchId}`,
        consumerGeneration: a.dispatchGeneration,
        consumerSource: 'dispatch'
      })
    ).toBeUndefined()
    expect(offerFencedDispatchMail(db, a, () => a).map((message) => message.messageId)).toEqual([
      aId
    ])
    expect(offerFencedDispatchMail(db, b, () => b).map((message) => message.messageId)).toEqual([
      bId
    ])
    expect(() => acknowledgeFencedDispatchMail(db, b, aId, () => b)).toThrow(
      expect.objectContaining({ code: 'stale_delivery' })
    )
  })

  it('does not allow a replacement to receive old mail even if it occupies the same pane', () => {
    const recipient = makeRecipient('a')
    const messageId = enqueue(recipient)
    const replacement = { ...recipient, processIncarnation: 'replacement' }
    db.db
      .prepare('UPDATE dispatch_contexts SET process_incarnation = ? WHERE id = ?')
      .run(replacement.processIncarnation, recipient.dispatchId)
    expect(() => offerFencedDispatchMail(db, recipient, () => replacement)).toThrow(
      expect.objectContaining({ code: 'consumer_fenced' })
    )
    expect(offerFencedDispatchMail(db, replacement, () => replacement)).toEqual([])
    expect(() =>
      acknowledgeFencedDispatchMail(db, replacement, messageId, () => replacement)
    ).toThrow(expect.objectContaining({ code: 'stale_delivery' }))
  })

  it('fences reoffer and acknowledgement when authority was revoked after offer', () => {
    const recipient = makeRecipient('a')
    const messageId = enqueue(recipient)
    const live = () => recipient
    expect(offerFencedDispatchMail(db, recipient, live)).toHaveLength(1)
    db.db
      .prepare("UPDATE dispatch_contexts SET capability_revoked_at = datetime('now') WHERE id = ?")
      .run(recipient.dispatchId)
    expect(() => offerFencedDispatchMail(db, recipient, live)).toThrow(
      expect.objectContaining({ code: 'consumer_fenced' })
    )
    expect(() => acknowledgeFencedDispatchMail(db, recipient, messageId, live)).toThrow(
      expect.objectContaining({ code: 'consumer_fenced' })
    )
  })

  it('retains a pending submission when migrating a v52 database', () => {
    const recipient = makeRecipient('a')
    const messageId = enqueue(recipient)
    db.db.exec(`
      ALTER TABLE fenced_dispatch_mail DROP COLUMN offered_at;
      ALTER TABLE fenced_dispatch_mail DROP COLUMN acknowledged_at;
      PRAGMA user_version = 52;
    `)
    db.close()
    db = new OrchestrationDb(join(directory, 'orchestration.sqlite3'))
    expect(offerFencedDispatchMail(db, recipient, () => recipient)).toEqual([
      { messageId, body: BODY, actor: ACTOR }
    ])
  })
})
