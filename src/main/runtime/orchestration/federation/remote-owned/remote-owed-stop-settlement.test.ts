import { afterEach, describe, expect, it, vi } from 'vitest'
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
import {
  closeRemoteRunLink,
  openRemoteRunLink,
  remoteServerPin
} from '../../db/remote-owned/remote-run-links'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { sendOwedRemoteStop } from './remote-owed-actions'
import { stopRemoteWorker } from './remote-owned-stop'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'server-b',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

function createFixture(stopReceipt: unknown) {
  const db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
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
  const runtime = {
    parts: {
      host: {
        getRuntimeId: () => 'rt_home',
        readMachineName: () => 'home-a'
      },
      orchestration: {
        getOrchestrationDb: () => db,
        ensureOrchestrationFederationRelay: vi.fn(),
        resolveOrchestrationWorkerServer: async () => SERVER,
        callOrchestrationWorkerServer,
        coordinatorApprovalsEnabled: () => false
      },
      mail: { notifyMessageArrived: vi.fn(), getPeerServerAnswerStatus: () => undefined }
    }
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

describe('unanswered stops for finished workers', () => {
  function completedWorker() {
    const fixture = createFixture(undefined)
    importRemoteOwnedItem(
      fixture.db,
      remoteServerPin(SERVER),
      makeWorkerStateQueueItem(
        fixture,
        1,
        { status: 'completed', workerState: 'succeeded', lastFailure: null },
        { status: 'completed', result: 'Done' }
      )
    )
    return fixture
  }

  it('acknowledges the queued stop without settling a completed Task again', async () => {
    const { db, runtime, link, taskId, dispatchId } = completedWorker()
    try {
      runtime.parts.orchestration.callOrchestrationWorkerServer.mockRejectedValue(
        new Error('Offline')
      )
      expect(db.tasks.getTask(taskId)?.status).toBe('completed')
      await expect(stopRemoteWorker(runtime, link, dispatchId, undefined)).resolves.toMatchObject({
        dispatchId,
        state: 'stop_requested',
        server: SERVER.name,
        next: expect.not.stringMatching(/Task.*settled/i)
      })
      expect(db.tasks.getTask(taskId)?.status).toBe('completed')
      expect(getRemoteDispatch(db, dispatchId)).toMatchObject({
        stop_owed: 1,
        task_settled_here: 0
      })
    } finally {
      db.close()
    }
  })

  it('rejects an unanswered stop when the link closes during the call', async () => {
    const { db, runtime, link, dispatchId } = completedWorker()
    try {
      runtime.parts.orchestration.callOrchestrationWorkerServer.mockImplementation(async () => {
        closeRemoteRunLink(db, link.conversation_id, 'Pairing closed')
        throw new Error('Offline')
      })
      await expect(stopRemoteWorker(runtime, link, dispatchId, undefined)).rejects.toThrow(
        'Offline'
      )
      expect(getRemoteDispatch(db, dispatchId)?.stop_owed).toBe(0)
    } finally {
      db.close()
    }
  })
})

describe('sendOwedRemoteStop settled-state reconciliation (#59429)', () => {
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
      expect(fixture.db.tasks.getTask(fixture.taskId)?.status).toBe('dispatched')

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
      expect(fixture.db.tasks.getTask(fixture.taskId)?.status).toBe('ready')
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

      fixture.runtime.parts.orchestration.callOrchestrationWorkerServer = vi
        .fn()
        .mockResolvedValue({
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

      fixture.runtime.parts.orchestration.callOrchestrationWorkerServer = vi
        .fn()
        .mockResolvedValue({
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
      expect(fixture.db.tasks.getTask(fixture.taskId)?.status).toBe('blocked')
    } finally {
      fixture.db.close()
    }
  })
})
