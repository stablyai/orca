import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import {
  hasBotOrchestrationHold,
  readBotOrchestrationSnapshot
} from './workspace-cleanup-bot-orchestration'

const dbs: OrchestrationDb[] = []
const dirs: string[] = []

afterEach(() => {
  while (dbs.length > 0) {
    dbs.pop()?.close()
  }
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

function openDb(dbPath = ':memory:'): OrchestrationDb {
  const db = new OrchestrationDb(dbPath)
  dbs.push(db)
  return db
}

function seedSettledWorker(
  db: OrchestrationDb,
  args: { runId: string; taskId: string; handle: string; worktreeId: string }
): string {
  db.createTask({ id: args.taskId, runId: args.runId, spec: 'work' })
  const dispatch = createRootDispatch(db, args.taskId, args.handle)
  db.db.prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`).run(dispatch.id)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, agent_terminal_handle, effects)
       VALUES (?, 'succeeded', 'released', ?, ?, '[]')`
    )
    .run(dispatch.id, args.worktreeId, args.handle)
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources (
         id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, worktree_id,
         terminal_handle, ownership_state, release_state
       ) VALUES (?, ?, ?, '[]', ?, ?, 'released', 'released')`
    )
    .run(`res_${args.taskId}`, dispatch.id, dispatch.id, args.worktreeId, args.handle)
  return dispatch.id
}

function sendWorkerDone(
  db: OrchestrationDb,
  args: { runId: string; taskId: string; dispatchId: string; handle: string }
): string {
  return db.insertMessage({
    from: args.handle,
    to: `run:${args.runId}`,
    runId: args.runId,
    subject: 'done',
    body: 'report',
    type: 'worker_done',
    payload: JSON.stringify({
      taskId: args.taskId,
      dispatchId: args.dispatchId,
      outcome: 'succeeded'
    }),
    senderDispatchId: args.dispatchId
  }).id
}

function readHold(db: OrchestrationDb, worktreeId: string) {
  const snap = readBotOrchestrationSnapshot({
    getOrchestrationDb: () => db,
    worktreeIds: [worktreeId],
    bots: []
  })
  expect(snap.status).toBe('ok')
  if (snap.status !== 'ok') {
    throw new Error('unexpected snapshot status')
  }
  const evidence = snap.byWorktreeId.get(worktreeId)
  return { evidence, held: hasBotOrchestrationHold(evidence) }
}

function unreadCount(db: OrchestrationDb, dispatchId: string): number {
  return Number(
    db.db
      .prepare('SELECT COUNT(*) AS n FROM unread_worker_report_dispatches WHERE dispatch_id = ?')
      .get(dispatchId)?.n
  )
}

function relaySequence(db: OrchestrationDb, conversationId: string, messageId: string): number {
  return Number(
    db.db
      .prepare(
        `SELECT sequence FROM federation_relay_items
         WHERE dispatch_id = ? AND direction = 'to_home' AND message_id = ?`
      )
      .get(conversationId, messageId)?.sequence
  )
}

describe('peer-run worker mail acknowledgment and cleanup holds', () => {
  it('marks relayed worker_done read on ack and keeps newer unacked reports held', () => {
    const db = openDb()
    const conversationId = 'peerconv_ack_1'
    const peerRunId = db.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: { runId: 'run_home_1', conversationId, label: 'Desktop' }
    }).run_id

    const wt1 = 'repo-1::/tmp/wt-1'
    const wt2 = 'repo-1::/tmp/wt-2'
    const d1 = seedSettledWorker(db, {
      runId: peerRunId,
      taskId: 'task_1',
      handle: 'term_w1',
      worktreeId: wt1
    })
    const d2 = seedSettledWorker(db, {
      runId: peerRunId,
      taskId: 'task_2',
      handle: 'term_w2',
      worktreeId: wt2
    })
    const msg1 = sendWorkerDone(db, {
      runId: peerRunId,
      taskId: 'task_1',
      dispatchId: d1,
      handle: 'term_w1'
    })
    const msg2 = sendWorkerDone(db, {
      runId: peerRunId,
      taskId: 'task_2',
      dispatchId: d2,
      handle: 'term_w2'
    })

    expect(readHold(db, wt1)).toMatchObject({ held: true, evidence: { hasUnreadReport: true } })
    expect(readHold(db, wt2)).toMatchObject({ held: true, evidence: { hasUnreadReport: true } })
    expect(unreadCount(db, d1)).toBe(1)
    expect(unreadCount(db, d2)).toBe(1)

    db.acknowledgeFederationRelay({
      dispatchId: conversationId,
      direction: 'to_home',
      throughSequence: relaySequence(db, conversationId, msg1)
    })

    expect(db.getMessageById(msg1)).toMatchObject({ read: 1, delivered_at: expect.any(String) })
    expect(unreadCount(db, d1)).toBe(0)
    expect(readHold(db, wt1)).toMatchObject({ held: false, evidence: { hasUnreadReport: false } })

    expect(db.getMessageById(msg2)).toMatchObject({ read: 0 })
    expect(unreadCount(db, d2)).toBe(1)
    expect(readHold(db, wt2)).toMatchObject({ held: true, evidence: { hasUnreadReport: true } })
  })

  it('backfills already-acked peer-run worker_mail on reopen without touching unacked or local mail', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-peer-ack-'))
    dirs.push(dir)
    const dbPath = join(dir, 'orchestration.sqlite')

    const db1 = openDb(dbPath)
    const conversationId = 'peerconv_backfill'
    const peerRunId = db1.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: { runId: 'run_home_bf', conversationId, label: 'Desktop' }
    }).run_id
    const localRunId = db1.createRun({
      objective: 'local',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id

    const wtAcked = 'repo-1::/tmp/wt-acked'
    const wtPending = 'repo-1::/tmp/wt-pending'
    const wtLocal = 'repo-1::/tmp/wt-local'
    const dAcked = seedSettledWorker(db1, {
      runId: peerRunId,
      taskId: 'task_a',
      handle: 'term_a',
      worktreeId: wtAcked
    })
    const dPending = seedSettledWorker(db1, {
      runId: peerRunId,
      taskId: 'task_p',
      handle: 'term_p',
      worktreeId: wtPending
    })
    const dLocal = seedSettledWorker(db1, {
      runId: localRunId,
      taskId: 'task_l',
      handle: 'term_l',
      worktreeId: wtLocal
    })

    const msgAcked = sendWorkerDone(db1, {
      runId: peerRunId,
      taskId: 'task_a',
      dispatchId: dAcked,
      handle: 'term_a'
    })
    const msgPending = sendWorkerDone(db1, {
      runId: peerRunId,
      taskId: 'task_p',
      dispatchId: dPending,
      handle: 'term_p'
    })
    const msgLocal = sendWorkerDone(db1, {
      runId: localRunId,
      taskId: 'task_l',
      dispatchId: dLocal,
      handle: 'term_l'
    })

    // Simulate pre-fix state: relay item was acknowledged while messages.read remained 0.
    db1.db
      .prepare(
        `UPDATE federation_relay_items SET acked_at = datetime('now')
         WHERE dispatch_id = ? AND direction = 'to_home' AND message_id = ?`
      )
      .run(conversationId, msgAcked)
    db1.db.prepare('UPDATE messages SET read = 0, delivered_at = NULL WHERE id = ?').run(msgAcked)
    db1.close()
    dbs.pop()

    const db2 = openDb(dbPath)
    expect(db2.getMessageById(msgAcked)).toMatchObject({
      read: 1,
      delivered_at: expect.any(String)
    })
    expect(unreadCount(db2, dAcked)).toBe(0)
    expect(readHold(db2, wtAcked)).toMatchObject({
      held: false,
      evidence: { hasUnreadReport: false }
    })

    expect(db2.getMessageById(msgPending)).toMatchObject({ read: 0 })
    expect(unreadCount(db2, dPending)).toBe(1)
    expect(readHold(db2, wtPending)).toMatchObject({
      held: true,
      evidence: { hasUnreadReport: true }
    })

    expect(db2.getMessageById(msgLocal)).toMatchObject({ read: 0 })
    expect(unreadCount(db2, dLocal)).toBe(1)
    expect(readHold(db2, wtLocal)).toMatchObject({
      held: true,
      evidence: { hasUnreadReport: true }
    })
  })

  it('leaves non-worker_mail items, rerouted messages, and rolled-back acks unread', () => {
    const db = openDb()
    const conversationId = 'peerconv_guard'
    const peerRunId = db.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: { runId: 'run_home_g', conversationId, label: 'Desktop' }
    }).run_id
    const d1 = seedSettledWorker(db, {
      runId: peerRunId,
      taskId: 'task_g',
      handle: 'term_g',
      worktreeId: 'repo-1::/tmp/wt-g'
    })
    const msgRerouted = sendWorkerDone(db, {
      runId: peerRunId,
      taskId: 'task_g',
      dispatchId: d1,
      handle: 'term_g'
    })
    db.db.prepare(`UPDATE messages SET to_handle = 'other_mailbox' WHERE id = ?`).run(msgRerouted)

    // Non-worker_mail relay row pointing at a local message must not mark it read.
    const localMsg = db.insertMessage({
      from: 'term_g',
      to: `run:${peerRunId}`,
      runId: peerRunId,
      subject: 'peer',
      type: 'status'
    }).id
    db.db
      .prepare(
        `UPDATE federation_relay_items SET kind = 'peer_mail'
         WHERE dispatch_id = ? AND direction = 'to_home' AND message_id = ?`
      )
      .run(conversationId, localMsg)

    db.acknowledgeFederationRelay({
      dispatchId: conversationId,
      direction: 'to_home',
      throughSequence: Math.max(
        relaySequence(db, conversationId, msgRerouted),
        relaySequence(db, conversationId, localMsg)
      )
    })
    expect(db.getMessageById(msgRerouted)).toMatchObject({ read: 0 })
    expect(db.getMessageById(localMsg)).toMatchObject({ read: 0 })

    // Rolled-back ack leaves messages.read at 0.
    const msgRollback = sendWorkerDone(db, {
      runId: peerRunId,
      taskId: 'task_g',
      dispatchId: d1,
      handle: 'term_g'
    })
    const seq = relaySequence(db, conversationId, msgRollback)
    expect(() =>
      db.acknowledgeFederationRelay({
        dispatchId: conversationId,
        direction: 'to_home',
        throughSequence: seq,
        settleRemoteReports: [{ sequence: seq, outcome: 'succeeded' }]
      })
    ).toThrow()
    expect(db.getMessageById(msgRollback)).toMatchObject({ read: 0 })
  })
})
