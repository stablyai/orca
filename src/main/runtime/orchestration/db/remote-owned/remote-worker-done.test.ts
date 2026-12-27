import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  peerMailAcknowledgment,
  peerWorkerReports,
  settleReadPeerWorkerReports
} from '../peer-runs/peer-worker-reports'
import { createPeerRunQueueTriggers } from '../peer-runs/peer-run-queue-sql'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { reconcileLifecycleMessage } from '../../workers/lifecycle/lifecycle-reconciliation'
import { getRemoteDispatch } from './remote-dispatch-records'
import { importRemoteOwnedItem } from './remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from './remote-placements'
import {
  getRemoteRunLink,
  openRemoteRunLink,
  remoteServerPin,
  type RemoteRunLinkRow
} from './remote-run-links'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const TASK = 'task_0123456789ab'
const KEY = 'start-key'

// A worker_done sent on the paired server, queued home by the server's own trigger, and reread by mail delivery here.
describe('worker_done from a worker on a paired server', () => {
  let home: OrchestrationDb
  let server: OrchestrationDb
  let link: RemoteRunLinkRow
  let peerRunId: string

  beforeEach(() => {
    home = new OrchestrationDb(':memory:')
    server = new OrchestrationDb(':memory:')
    const homeRunId = home.runs.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
    link = openRemoteRunLink(home, homeRunId, SERVER)
    reserveRemotePlacement(home, {
      link,
      taskId: TASK,
      requestKey: KEY,
      create: { spec: 'work' },
      creator: { kind: 'system' }
    })
    peerRunId = server.peerRuns.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: { runId: homeRunId, conversationId: link.conversation_id, label: 'home' }
    }).run_id
  })
  afterEach(() => {
    vi.useRealTimers()
    home.close()
    server.close()
  })

  function startOnServer(taskId: string, terminal: string): string {
    if (!server.tasks.getTask(taskId)) {
      server.tasks.createTask({ id: taskId, spec: 'work', runId: peerRunId })
    }
    return createRootDispatch(server, taskId, terminal).id
  }

  /** Sends worker_done on the server, as a worker there does. */
  function sendWorkerDone(dispatchId: string, payload: { taskId: string; dispatchId: string }) {
    const sent = server.messages.insertMessage({
      from: 'term_worker',
      to: `run:${peerRunId}`,
      subject: 'done',
      body: 'report',
      type: 'worker_done',
      payload: JSON.stringify({ ...payload, outcome: 'succeeded' }),
      runId: peerRunId,
      workerSettings: { runtime: { source: 'admitted', effort: 'medium' } },
      senderDispatchId: dispatchId
    })
    expect(sent.payload).toContain('workerSettings')
    return sent
  }

  /** Imports everything the server queued home, as the pull loop does under the server's current pin. */
  function importQueuedHome(pin = remoteServerPin(SERVER)) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
    const items = server.db
      .prepare(
        `SELECT sequence, message_id AS messageId, kind, payload FROM federation_relay_items
         WHERE dispatch_id = ? AND direction = 'to_home' ORDER BY sequence`
      )
      .all(link.conversation_id) as {
      sequence: number
      messageId: string
      kind: string
      payload: string
    }[]
    for (const item of items) {
      importRemoteOwnedItem(home, pin, { ...item, conversationId: link.conversation_id })
    }
  }

  /** Sends worker_done on the server, imports everything it queued home, and rereads it here. */
  function deliverWorkerDone(dispatchId: string, payload: { taskId: string; dispatchId: string }) {
    const sent = sendWorkerDone(dispatchId, payload)
    importQueuedHome()
    return {
      result: reconcileLifecycleMessage(home, home.inbox.getMessageById(sent.id)!),
      message: home.inbox.getMessageById(sent.id)!
    }
  }

  function pendingItems() {
    return server.relayAcks.listPendingFederationRelay(link.conversation_id, 'to_home')
  }

  function pendingWorker(): string {
    server.tasks.createTask({ id: TASK, spec: 'work', runId: peerRunId })
    return server.workerStarts.createStartingWorkerDispatch({
      taskId: TASK,
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      startOptions: {}
    }).dispatch.id
  }

  it('preserves the confirmed dispatch time across a delayed queue import', () => {
    const id = pendingWorker()
    expect(server.dispatches.getDispatchContextById(id)?.dispatched_at).toBeNull()
    importQueuedHome()
    expect(getRemoteDispatch(home, id)?.dispatched_at).toBeNull()

    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'))
    server.workerDispatches.markWorkerDispatchReady(id)
    server.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed', completed_at = ? WHERE id = ?")
      .run('2026-01-01T10:05:00Z', id)
    importQueuedHome()
    expect(getRemoteDispatch(home, id)).toMatchObject({
      dispatched_at: '2026-01-01T10:00:00.000Z',
      completed_at: '2026-01-01T10:05:00Z'
    })
  })

  it('refreshes an imported but unacknowledged legacy failure without rewriting its history', () => {
    const id = pendingWorker()
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'))
    server.workerDispatches.markWorkerDispatchReady(id)
    server.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'failed', last_failure = ?, completed_at = ? WHERE id = ?"
      )
      .run('unobserved prompt', '2026-01-01T10:01:00Z', id)
    importQueuedHome()
    expect(getRemoteDispatch(home, id)?.completed_at).toBe('2026-01-01T10:01:00Z')

    // A rolled-back server sends a correction without timestamps.
    server.db.prepare('INSERT INTO peer_run_corrections (dispatch_id) VALUES (?)').run(id)
    server.db
      .prepare('UPDATE dispatch_contexts SET last_failure = ?, completed_at = ? WHERE id = ?')
      .run('reported failure', '2026-01-01T10:05:00Z', id)
    server.db.prepare('DELETE FROM peer_run_corrections WHERE dispatch_id = ?').run(id)
    server.db.exec(`
      UPDATE federation_relay_items
      SET payload = json_remove(payload, '$.dispatch.dispatchedAt', '$.dispatch.completedAt')
      WHERE kind = 'worker_state' AND json_extract(payload, '$.correctedUnobservedPrompt')
    `)

    importQueuedHome()
    expect(getRemoteDispatch(home, id)).toMatchObject({
      last_failure: 'reported failure',
      dispatched_at: '2026-01-01T10:00:00.000Z',
      completed_at: null
    })
    const before = pendingItems()
    createPeerRunQueueTriggers(server.db)
    createPeerRunQueueTriggers(server.db)
    importQueuedHome()
    expect(getRemoteDispatch(home, id)).toMatchObject({
      last_failure: 'reported failure',
      dispatched_at: '2026-01-01T10:00:00.000Z',
      completed_at: '2026-01-01T10:05:00Z'
    })
    expect(pendingItems().slice(0, before.length)).toEqual(before)
    expect(pendingItems()).toHaveLength(before.length + 1)
  })

  it('does not export a legacy pending timestamp when a worker fails to start', () => {
    const id = pendingWorker()
    server.db
      .prepare('UPDATE dispatch_contexts SET dispatched_at = created_at WHERE id = ?')
      .run(id)
    server.workerDispatches.failWorkerStart(id, 'launch', 'failed to launch')
    importQueuedHome()
    expect(getRemoteDispatch(home, id)).toMatchObject({ status: 'failed', dispatched_at: null })
  })

  it('keeps an acknowledged worker report unread until its own coordinator reads it', async () => {
    const dispatchId = startOnServer(TASK, 'term_worker')
    recordRemoteStart(home, {
      conversationId: link.conversation_id,
      taskId: TASK,
      dispatchId,
      requestKey: KEY,
      peerRunId
    })
    const { message } = deliverWorkerDone(dispatchId, { taskId: TASK, dispatchId })
    const transferred = server.relayAcks.listPendingFederationRelay(link.conversation_id, 'to_home')
    server.relayAcks.acknowledgeFederationRelay({
      dispatchId: link.conversation_id,
      direction: 'to_home',
      throughSequence: transferred.at(-1)!.sequence
    })
    const checks = await peerWorkerReports(server, 'fp_home')
    const ack = () => peerMailAcknowledgment(home, remoteServerPin(SERVER), new Map(), checks)
    expect(await ack()).toBeUndefined()
    home.inbox.markAsReadAndDelivered([message.id], { kind: 'terminal', handle: 'term_coord' })
    const read = (await ack())?.readReports ?? []
    settleReadPeerWorkerReports(server, 'other_pairing', read)
    expect(server.inbox.getMessageById(message.id)?.read).toBe(0)
    settleReadPeerWorkerReports(server, 'fp_home', read)
    expect(server.inbox.getMessageById(message.id)?.read).toBe(1)
  })

  it('keeps the link, the result and the receipt when only the local port of the pairing moved', async () => {
    const moved = remoteServerPin({ ...SERVER, pairingRevision: 2 })
    const dispatchId = startOnServer(TASK, 'term_worker')
    recordRemoteStart(home, {
      conversationId: link.conversation_id,
      taskId: TASK,
      dispatchId,
      requestKey: KEY,
      peerRunId
    })
    const sent = sendWorkerDone(dispatchId, { taskId: TASK, dispatchId })
    // The server settles its own Dispatch, which queues the Task's result home as worker_state.
    expect(reconcileLifecycleMessage(server, sent)).toMatchObject({ action: 'completed' })
    importQueuedHome(moved)
    expect(home.tasks.getTask(TASK)?.status).toBe('completed')
    expect(getRemoteRunLink(home, link.conversation_id)?.state).toBe('open')
    const transferred = server.relayAcks.listPendingFederationRelay(link.conversation_id, 'to_home')
    server.relayAcks.acknowledgeFederationRelay({
      dispatchId: link.conversation_id,
      direction: 'to_home',
      throughSequence: transferred.at(-1)!.sequence
    })
    const checks = await peerWorkerReports(server, 'fp_home')
    home.inbox.markAsReadAndDelivered([sent.id], { kind: 'terminal', handle: 'term_coord' })
    const read = (await peerMailAcknowledgment(home, moved, new Map(), checks))?.readReports ?? []
    settleReadPeerWorkerReports(server, 'fp_home', read)
    expect(server.inbox.getMessageById(sent.id)?.read).toBe(1)
  })

  it('still rejects a report naming a Dispatch or Task this Orca does not know', () => {
    const dispatchId = startOnServer(TASK, 'term_worker')
    recordRemoteStart(home, {
      conversationId: link.conversation_id,
      taskId: TASK,
      dispatchId,
      requestKey: KEY,
      peerRunId
    })
    expect(
      deliverWorkerDone(dispatchId, { taskId: TASK, dispatchId: 'ctx_nowhere' }).result
    ).toMatchObject({ action: 'rejected', code: 'unknown_dispatch' })
    expect(
      deliverWorkerDone(dispatchId, { taskId: 'task_nowhere', dispatchId }).result
    ).toMatchObject({ action: 'rejected', code: 'unknown_task' })
  })
})
