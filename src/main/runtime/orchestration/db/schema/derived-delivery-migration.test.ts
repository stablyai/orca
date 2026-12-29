import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { dropDerivedDeliverySchema } from './derived-delivery-test-fixture'
import { resolveOrchestrationMigrationStartVersion } from './orchestration-schema-version-skew'
import { createRootDispatch, reattachDispatchConsumer } from '../root-dispatch-test-fixture'
import { SCHEMA_VERSION } from '../contract-constants'

describe('derived delivery migration', () => {
  const connections: OrchestrationDb[] = []
  const directories: string[] = []
  afterEach(() => {
    for (const db of connections.splice(0)) {
      db.close()
    }
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  function open(path: string) {
    const db = new OrchestrationDb(path)
    connections.push(db)
    return db
  }
  function databasePath() {
    const directory = mkdtempSync(join(tmpdir(), 'orca-derived-delivery-'))
    directories.push(directory)
    return join(directory, 'orchestration.db')
  }

  it('preserves batch identity and terminal facts while removing a persisted wedge', () => {
    const path = databasePath()
    const original = open(path)
    const run = original.runs.createRun({
      objective: 'upgrade',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: 'tab:11111111-1111-4111-8111-111111111111'
    })
    const params = { runId: run.id, consumerGeneration: run.consumer_generation }
    const old = original.messages.insertMessage({
      runId: run.id,
      from: 'worker',
      to: `run:${run.id}`,
      subject: 'old'
    })
    const batch = original.mailboxDeliveries.getDeliveryRaw(
      original.runDeliveries.getOrCreateRunDelivery(params)!.delivery.id
    )!
    const next = original.messages.insertMessage({
      runId: run.id,
      from: 'worker',
      to: `run:${run.id}`,
      subject: 'next'
    })
    connections.pop()!.close()
    const raw = new Database(path)
    dropDerivedDeliverySchema(raw)
    raw.prepare('UPDATE messages SET read = 1 WHERE id = ?').run(old.id)
    raw.exec(`
      INSERT INTO deliveries (id, run_id, mailbox_handle, consumer_generation, message_ids, status, created_at, acknowledged_at)
      VALUES ('history_ack', '${run.id}', 'run:${run.id}', 1, '[]', 'acknowledged', '2026-01-01 00:00:00', '2026-01-02 00:00:00'),
             ('history_fence', '${run.id}', 'run:${run.id}', 1, '[]', 'fenced', '2026-01-03 00:00:00', NULL);
    `)
    raw.pragma('user_version = 40')
    raw.close()
    const db = open(path)
    expect(db.mailboxDeliveries.getDeliveryRaw(batch.id)).toEqual(batch)
    expect(db.runDeliveries.hasOutstandingRunDelivery(run.id)).toBe(false)
    expect(db.mailboxDeliveries.getDeliveryRaw('history_ack')).toMatchObject({
      acknowledged_at: '2026-01-02 00:00:00',
      status: 'acknowledged'
    })
    expect(db.mailboxDeliveries.getDeliveryRaw('history_fence')).toMatchObject({
      acknowledged_at: null,
      status: 'fenced'
    })
    expect(() =>
      db.runDeliveries.acknowledgeRunDelivery({
        ...params,
        deliveryId: 'history_fence',
        taker: { kind: 'orca' }
      })
    ).toThrow(expect.objectContaining({ code: 'consumer_fenced' }))
    expect(
      db.runDeliveries.getOrCreateRunDelivery(params)?.messages.map((message) => message.id)
    ).toEqual([next.id])
    expect(db.mailboxDeliveries.getDeliveryRaw(batch.id)?.acknowledged_at).toBeNull()
    expect(resolveOrchestrationMigrationStartVersion(db.db, SCHEMA_VERSION, SCHEMA_VERSION)).toBe(
      SCHEMA_VERSION
    )
    const reopened = open(path)
    expect(
      reopened.runDeliveries.getOrCreateRunDelivery(params)?.messages.map((message) => message.id)
    ).toEqual([next.id])
  })

  it.each(['dispatch', 'attachment'] as const)(
    'fences a stale %s consumer across connections even after its batch is read',
    (consumerSource) => {
      const path = databasePath()
      const db = open(path)
      const run = db.runs.createRun({
        objective: 'worker connections',
        coordinatorHandle: 'coord',
        coordinatorPaneKey: 'tab:11111111-1111-4111-8111-111111111111'
      })
      const dispatchId =
        consumerSource === 'dispatch'
          ? createRootDispatch(
              db,
              db.tasks.createTask({ spec: 'work', runId: run.id }).id,
              'worker'
            ).id
          : 'ctx_remote'
      if (consumerSource === 'attachment') {
        db.remoteAttachments.createRemoteDispatchAttachment({
          runId: run.id,
          dispatchId,
          taskId: 'task_remote',
          homePeerFingerprint: 'peer',
          runtimeEpoch: 'epoch',
          protocolVersion: 1,
          mutationReceipt: {
            callerFingerprint: 'peer',
            requestId: 'attach',
            method: 'orchestration.federationAttachStart',
            payloadHash: 'hash'
          }
        })
      }
      const mailboxHandle = `dispatch:${dispatchId}`
      const message = db.messages.insertMessage({
        runId: run.id,
        from: 'coord',
        to: mailboxHandle,
        subject: 'old'
      })
      const params = { runId: run.id, mailboxHandle, consumerGeneration: 0, consumerSource }
      const batch = db.mailboxDeliveries.getOrCreateMailboxDelivery(params)!
      const peer = open(path)
      peer.inbox.markAsRead([message.id], { kind: 'orca' })
      const authority = {
        dispatchId,
        paneKey: 'other:22222222-2222-4222-9222-222222222222',
        processIncarnation: 'worker:2'
      }
      if (consumerSource === 'dispatch') {
        reattachDispatchConsumer(peer, authority)
      } else {
        peer.remoteAuthority.prepareRemoteAttachmentAuthority({
          ...authority,
          worktreeId: 'folder',
          terminalHandle: 'replacement',
          setupState: 'not_applicable',
          effects: []
        })
      }
      expect(db.mailboxDeliveries.getDeliveryRaw(batch.delivery.id)).toMatchObject({
        status: 'fenced',
        acknowledged_at: null
      })
      peer.messages.insertMessage({
        runId: run.id,
        from: 'coord',
        to: mailboxHandle,
        subject: 'next'
      })
      expect(() => db.mailboxDeliveries.getOrCreateMailboxDelivery(params)).toThrow(
        expect.objectContaining({ code: 'consumer_fenced' })
      )
      expect(() =>
        db.mailboxDeliveries.acknowledgeMailboxDelivery({
          ...params,
          deliveryId: batch.delivery.id,
          taker: { kind: 'orca' }
        })
      ).toThrow(expect.objectContaining({ code: 'consumer_fenced' }))
      expect(
        peer.mailboxDeliveries.getOrCreateMailboxDelivery({ ...params, consumerGeneration: 1 })
          ?.messages[0].subject
      ).toBe('next')
    }
  )
})
