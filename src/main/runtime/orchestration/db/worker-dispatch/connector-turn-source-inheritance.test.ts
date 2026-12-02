import { afterEach, describe, expect, it } from 'vitest'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { isConversationReport } from '../../../../external-conversations/external-conversation-turn-opener'
import { readConnectorWorkerCandidates } from '../connector-workers/connector-worker-candidates'
import type { DispatchCreator } from '../dispatch-depth'
import { OrchestrationDb } from '../orchestration-db'
import { structuredMailSource } from '../../mailbox/structured-mail/structured-mail-source'
import { openRemoteRunLink } from '../remote-owned/remote-run-links'
import { recordRemoteStart, reserveRemotePlacement } from '../remote-owned/remote-placements'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'

const BOT_SESSION = '7d3c1e52-9a4b-4f0e-8c21-5b6a7f8e9d01'
const OTHER_SESSION = '8e4d2f63-0b5c-4a1f-9d32-6c7b8a9f0e12'
if (!isOrcaSessionId(BOT_SESSION) || !isOrcaSessionId(OTHER_SESSION)) {
  throw new Error('fixture needs Orca session ids')
}

const BOT_CONNECTOR_TURN: DispatchCreator = {
  kind: 'session',
  orcaSessionId: BOT_SESSION,
  turnSource: 'connector'
}
const BOT_NON_CONNECTOR_TURN: DispatchCreator = {
  kind: 'session',
  orcaSessionId: BOT_SESSION
}
const OTHER_BOT_NON_CONNECTOR_TURN: DispatchCreator = {
  kind: 'session',
  orcaSessionId: OTHER_SESSION
}

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

const open: OrchestrationDb[] = []
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

function newDb(): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  open.push(db)
  return db
}

function reportWorkerDoneToThread(
  db: OrchestrationDb,
  runId: string,
  dispatchId: string,
  taskId: string
): boolean {
  const workerHandle = `term_worker_${dispatchId}`
  db.db
    .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
    .run(workerHandle, dispatchId)
  const message = db.insertMessage({
    from: workerHandle,
    to: `run:${runId}`,
    subject: 'Done',
    body: 'Finished work',
    type: 'worker_done',
    priority: 'normal',
    payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' }),
    runId,
    senderDispatchId: dispatchId
  })
  const from = structuredMailSource({
    db,
    mailboxHandle: `run:${runId}`,
    dispatchId: null,
    batch: [message],
    senderSnapshot: () => ({ name: 'worker', agent: null })
  })
  return isConversationReport({ kind: 'message', role: 'user', blocks: [], from })
}

describe('direct connector creator_turn_source inheritance', () => {
  it('inherits connector across same-creator follow-ups and retries, routing reports to the thread and keeping live status polling', () => {
    const db = newDb()
    const run = db.createRun({
      objective: 'o',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_SESSION
    })

    const initial = db.createStartingWorkerDispatch({
      creator: BOT_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'initial work',
      taskRunId: run.id,
      startOptions: {}
    })
    expect(initial.dispatch.creator_turn_source).toBe('connector')

    // Follow-up created during a non-connector turn (e.g., agent-mail / item / watch-pr).
    const followUp = db.createStartingWorkerDispatch({
      creator: BOT_NON_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'follow-up work',
      taskRunId: run.id,
      followUpOf: initial.dispatch.id,
      startOptions: {}
    })
    expect(followUp.dispatch.creator_turn_source).toBe('connector')
    expect(reportWorkerDoneToThread(db, run.id, followUp.dispatch.id, followUp.task.id)).toBe(true)
    expect(
      readConnectorWorkerCandidates(db, [BOT_SESSION], Date.now()).candidates.map(
        (candidate) => candidate.row.dispatchId
      )
    ).toContain(followUp.dispatch.id)

    // Multi-hop follow-up inherits in O(1) from the immediate predecessor.
    const secondFollowUp = db.createStartingWorkerDispatch({
      creator: BOT_NON_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'second follow-up',
      taskRunId: run.id,
      followUpOf: followUp.dispatch.id,
      startOptions: {}
    })
    expect(secondFollowUp.dispatch.creator_turn_source).toBe('connector')
    expect(
      reportWorkerDoneToThread(db, run.id, secondFollowUp.dispatch.id, secondFollowUp.task.id)
    ).toBe(true)

    // Retry created during a non-connector turn inherits connector as well.
    db.failWorkerStart(initial.dispatch.id, 'agent_readiness', 'timed out')
    const retry = db.createStartingWorkerDispatch({
      creator: BOT_NON_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: initial.task.id,
      retryOf: initial.dispatch.id,
      startOptions: {}
    })
    expect(retry.dispatch.creator_turn_source).toBe('connector')
    expect(reportWorkerDoneToThread(db, run.id, retry.dispatch.id, retry.task.id)).toBe(true)
    expect(
      readConnectorWorkerCandidates(db, [BOT_SESSION], Date.now()).candidates.map(
        (candidate) => candidate.row.dispatchId
      )
    ).toContain(retry.dispatch.id)
  })

  it('keeps cross-creator follow-ups and Orca-only dispatches in Orca', () => {
    const db = newDb()
    const run = db.createRun({
      objective: 'o',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_SESSION
    })

    const connectorStart = db.createStartingWorkerDispatch({
      creator: BOT_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'connector work',
      taskRunId: run.id,
      startOptions: {}
    })

    const crossCreatorFollowUp = db.createStartingWorkerDispatch({
      creator: OTHER_BOT_NON_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'other creator follow-up',
      taskRunId: run.id,
      followUpOf: connectorStart.dispatch.id,
      startOptions: {}
    })
    expect(crossCreatorFollowUp.dispatch.creator_turn_source).toBeNull()
    expect(readConnectorWorkerCandidates(db, [OTHER_SESSION], Date.now()).candidates).toHaveLength(
      0
    )

    const orcaStart = db.createStartingWorkerDispatch({
      creator: BOT_NON_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'orca-only work',
      taskRunId: run.id,
      startOptions: {}
    })
    const orcaFollowUp = db.createStartingWorkerDispatch({
      creator: BOT_NON_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'orca-only follow-up',
      taskRunId: run.id,
      followUpOf: orcaStart.dispatch.id,
      startOptions: {}
    })
    expect(orcaFollowUp.dispatch.creator_turn_source).toBeNull()
    expect(
      reportWorkerDoneToThread(db, run.id, orcaFollowUp.dispatch.id, orcaFollowUp.task.id)
    ).toBe(false)
    expect(
      readConnectorWorkerCandidates(db, [BOT_SESSION], Date.now()).candidates.map(
        (candidate) => candidate.row.dispatchId
      )
    ).not.toContain(orcaFollowUp.dispatch.id)
  })

  it('inherits connector when retrying a proven remote dispatch locally, but not an unproven one', () => {
    const db = newDb()
    const run = db.createRun({
      objective: 'o',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_SESSION
    })
    const link = openRemoteRunLink(db, run.id, SERVER)
    const taskId = 'task_remote_retry_1'
    reserveRemotePlacement(db, {
      link,
      taskId,
      requestKey: 'key-1',
      create: { spec: 'remote work' },
      creator: BOT_CONNECTOR_TURN
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId,
      dispatchId: 'ctx_remote_proven',
      requestKey: 'key-1'
    })
    db.db
      .prepare(
        "UPDATE remote_dispatches SET status = 'failed', worker_state = 'failed' WHERE dispatch_id = ?"
      )
      .run('ctx_remote_proven')
    db.db.prepare("UPDATE tasks SET status = 'failed' WHERE id = ?").run(taskId)

    const localRetry = db.createStartingWorkerDispatch({
      creator: BOT_NON_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId,
      retryOf: 'ctx_remote_proven',
      startOptions: {}
    })
    expect(localRetry.dispatch.creator_turn_source).toBe('connector')
    expect(reportWorkerDoneToThread(db, run.id, localRetry.dispatch.id, taskId)).toBe(true)

    // Unproven remote attempt (asker_proven = 0) must not inherit connector on local retry.
    const unprovenTaskId = 'task_remote_retry_2'
    reserveRemotePlacement(db, {
      link,
      taskId: unprovenTaskId,
      requestKey: 'key-2',
      create: { spec: 'remote unproven work' },
      creator: BOT_CONNECTOR_TURN
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: unprovenTaskId,
      dispatchId: 'ctx_remote_unproven',
      requestKey: 'key-2'
    })
    db.db
      .prepare(
        "UPDATE remote_dispatches SET status = 'failed', worker_state = 'failed', asker_proven = 0 WHERE dispatch_id = ?"
      )
      .run('ctx_remote_unproven')
    db.db.prepare("UPDATE tasks SET status = 'failed' WHERE id = ?").run(unprovenTaskId)

    const unprovenRetry = db.createStartingWorkerDispatch({
      creator: BOT_NON_CONNECTOR_TURN,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: unprovenTaskId,
      retryOf: 'ctx_remote_unproven',
      startOptions: {}
    })
    expect(unprovenRetry.dispatch.creator_turn_source).toBeNull()
    expect(reportWorkerDoneToThread(db, run.id, unprovenRetry.dispatch.id, unprovenTaskId)).toBe(
      false
    )
  })
})
