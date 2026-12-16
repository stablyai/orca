import { afterEach, describe, expect, it, vi } from 'vitest'
import { readServerOwnedWorkers } from '../../../../bots/bot-work-server-owned-worker'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import {
  getRemoteDispatch,
  oweRemoteDispatchStop,
  recordRemoteDispatchState
} from '../../db/remote-owned/remote-dispatch-records'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { sendOwedRemoteStop } from './remote-owed-actions'
import { remoteWorkerShow } from './remote-owned-reads'
import type { RemoteOwnedRuntime } from './remote-owned-calls'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'server-b',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

function createFixture(stopReceipt: unknown) {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'paired stop proof',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: null
  })
  const link = openRemoteRunLink(db, run.id, SERVER)
  const taskId = 'task_0123456789ab'
  const dispatchId = 'ctx_remote_001'
  reserveRemotePlacement(db, {
    link,
    taskId,
    requestKey: 'req_start_1',
    creator: { kind: 'terminal', handle: 'term_coord' },
    create: { spec: 'do work' }
  })
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId,
    dispatchId,
    requestKey: 'req_start_1',
    peerRunId: 'run_peer_1',
    answeredTaskId: taskId,
    agent: 'codex'
  })
  recordRemoteDispatchState(db, dispatchId, {
    status: 'dispatched',
    worker_state: 'ready',
    last_failure: null,
    agent: 'codex'
  })
  const callOrchestrationWorkerServer = vi.fn().mockResolvedValue(stopReceipt)
  const runtime: RemoteOwnedRuntime & {
    getPeerServerAnswerStatus: () => undefined
  } = {
    getOrchestrationDb: () => db,
    getRuntimeId: () => 'rt_home',
    resolveOrchestrationWorkerServer: async () => SERVER,
    callOrchestrationWorkerServer,
    notifyMessageArrived: vi.fn(),
    readMachineName: () => 'home-a',
    getFederationLeases: () => {
      throw new Error('stop settlement reads no leases')
    },
    getPeerServerAnswerStatus: () => undefined
  }
  return { db, run, link, taskId, dispatchId, runtime }
}

function makeWorkerStateQueueItem(
  fixture: ReturnType<typeof createFixture>,
  sequence: number,
  dispatch: {
    status: 'completed' | 'failed' | 'circuit_broken'
    workerState: 'succeeded' | 'failed' | 'stopped' | 'abandoned' | null
    lastFailure: string | null
  },
  task: { status: 'completed' | 'failed' | 'ready' | 'blocked'; result: string | null }
) {
  const id = `msg_state_${sequence}`
  return {
    conversationId: fixture.link.conversation_id,
    sequence,
    messageId: id,
    kind: 'worker_state',
    payload: JSON.stringify({
      v: 1,
      id,
      homeRunId: fixture.run.id,
      peerRunId: 'run_peer_1',
      dispatch: {
        id: fixture.dispatchId,
        taskId: fixture.taskId,
        status: dispatch.status,
        workerState: dispatch.workerState,
        lastFailure: dispatch.lastFailure,
        agent: 'codex',
        worktreeId: null,
        creatorDispatchId: null,
        followUpOf: null
      },
      task: {
        status: task.status,
        result: task.result
      },
      correctedUnobservedPrompt: false,
      removed: null
    })
  }
}

afterEach(() => vi.restoreAllMocks())

describe('sendOwedRemoteStop settled-state reconciliation (#59429)', () => {
  it('reconciles already-settled succeeded state for reads while preserving Task settlement for the real queue result', async () => {
    const fixture = createFixture({
      dispatchId: 'ctx_remote_001',
      state: 'succeeded',
      alreadySettled: true,
      processAction: 'none'
    })
    try {
      const owed = oweRemoteDispatchStop(fixture.db, fixture.dispatchId, 'stop_key_1')!
      await sendOwedRemoteStop(fixture.runtime, owed.record)

      const updated = getRemoteDispatch(fixture.db, fixture.dispatchId)!
      expect(updated).toMatchObject({
        status: 'completed',
        worker_state: 'succeeded',
        stop_owed: 0
      })
      // Stop proof carries no Task result; Task remains dispatched until the queue delivers it.
      expect(fixture.db.getTask(fixture.taskId)?.status).toBe('dispatched')

      const botWork = await readServerOwnedWorkers(fixture.runtime, [fixture.dispatchId])
      expect(botWork.get(fixture.dispatchId)?.state).toBe('completed')

      const shown = await remoteWorkerShow(fixture.runtime, updated)
      expect(shown.dispatch.status).toBe('completed')
      expect(shown.worker.state).toBe('succeeded')

      // Late queue item settles the Task with the authoritative upstream result.
      importRemoteOwnedItem(
        fixture.db,
        remoteServerPin(SERVER),
        makeWorkerStateQueueItem(
          fixture,
          1,
          { status: 'completed', workerState: 'succeeded', lastFailure: null },
          { status: 'completed', result: 'real upstream result from server' }
        )
      )
      expect(fixture.db.getTask(fixture.taskId)).toMatchObject({
        status: 'completed',
        result: 'real upstream result from server'
      })
    } finally {
      fixture.db.close()
    }
  })

  it('keeps Task open after a failed stop proof so server restart recovery (ready) still applies', async () => {
    const fixture = createFixture({
      dispatchId: 'ctx_remote_001',
      state: 'failed',
      alreadySettled: true,
      processAction: 'none'
    })
    try {
      const owed = oweRemoteDispatchStop(fixture.db, fixture.dispatchId, 'stop_key_2')!
      await sendOwedRemoteStop(fixture.runtime, owed.record)

      expect(getRemoteDispatch(fixture.db, fixture.dispatchId)).toMatchObject({
        status: 'failed',
        worker_state: 'failed',
        stop_owed: 0
      })
      expect(fixture.db.getTask(fixture.taskId)?.status).toBe('dispatched')

      importRemoteOwnedItem(
        fixture.db,
        remoteServerPin(SERVER),
        makeWorkerStateQueueItem(
          fixture,
          1,
          { status: 'failed', workerState: 'abandoned', lastFailure: 'server restarted' },
          { status: 'ready', result: null }
        )
      )
      expect(fixture.db.getTask(fixture.taskId)?.status).toBe('ready')
    } finally {
      fixture.db.close()
    }
  })

  it('reconciles stopped receipts to blocked and rejects non-terminal or mismatched stop proofs', async () => {
    const fixture = createFixture({
      dispatchId: 'ctx_remote_001',
      state: 'ready',
      alreadySettled: true,
      processAction: 'none'
    })
    try {
      const owed = oweRemoteDispatchStop(fixture.db, fixture.dispatchId, 'stop_key_3')!
      await sendOwedRemoteStop(fixture.runtime, owed.record)
      expect(getRemoteDispatch(fixture.db, fixture.dispatchId)).toMatchObject({
        status: 'dispatched',
        worker_state: 'ready',
        stop_owed: 1
      })

      fixture.runtime.callOrchestrationWorkerServer = vi.fn().mockResolvedValue({
        dispatchId: 'ctx_other_dispatch',
        state: 'stopped',
        alreadySettled: false,
        processAction: 'closed_agent_terminal'
      })
      const owedAfterNonTerminal = getRemoteDispatch(fixture.db, fixture.dispatchId)!
      await sendOwedRemoteStop(fixture.runtime, owedAfterNonTerminal)
      expect(getRemoteDispatch(fixture.db, fixture.dispatchId)).toMatchObject({
        status: 'dispatched',
        worker_state: 'ready',
        stop_owed: 1
      })

      fixture.runtime.callOrchestrationWorkerServer = vi.fn().mockResolvedValue({
        dispatchId: 'ctx_remote_001',
        state: 'stopped',
        alreadySettled: false,
        processAction: 'closed_agent_terminal'
      })
      await sendOwedRemoteStop(fixture.runtime, getRemoteDispatch(fixture.db, fixture.dispatchId)!)
      expect(getRemoteDispatch(fixture.db, fixture.dispatchId)).toMatchObject({
        status: 'failed',
        worker_state: 'stopped',
        last_failure: 'stopped',
        stop_owed: 0
      })
      expect(fixture.db.getTask(fixture.taskId)?.status).toBe('blocked')
    } finally {
      fixture.db.close()
    }
  })
})
