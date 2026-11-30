import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PeerMailAckParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { PeerMailRelay } from '../../federation/peer-mail/peer-mail-relay'
import { reconcileLifecycleMessage } from '../../workers/lifecycle/lifecycle-reconciliation'
import { importRemoteOwnedItem } from './remote-owned-import'
import { adoptRemoteAttempt, recordRemoteStart, reserveRemotePlacement } from './remote-placements'
import { openRemoteRunLink, remoteServerPin, type RemoteRunLinkRow } from './remote-run-links'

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
    const homeRunId = home.createRun({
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
    peerRunId = server.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: { runId: homeRunId, conversationId: link.conversation_id, label: 'home' }
    }).run_id
  })
  afterEach(() => {
    home.close()
    server.close()
  })

  function startOnServer(taskId: string, terminal: string): string {
    if (!server.getTask(taskId)) {
      server.createTask({ id: taskId, spec: 'work', runId: peerRunId })
    }
    return createRootDispatch(server, taskId, terminal).id
  }

  function queueWorkerDone(dispatchId: string, payload: { taskId: string; dispatchId: string }) {
    return server.insertMessage({
      from: 'term_worker',
      to: `run:${peerRunId}`,
      subject: 'done',
      body: 'report',
      type: 'worker_done',
      payload: JSON.stringify({ ...payload, outcome: 'succeeded' }),
      runId: peerRunId,
      senderDispatchId: dispatchId
    })
  }

  /** Sends worker_done on the server, imports everything it queued home, and rereads it here. */
  function deliverWorkerDone(dispatchId: string, payload: { taskId: string; dispatchId: string }) {
    const sent = queueWorkerDone(dispatchId, payload)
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
      importRemoteOwnedItem(home, remoteServerPin(SERVER), {
        ...item,
        conversationId: link.conversation_id
      })
    }
    return {
      result: reconcileLifecycleMessage(home, home.getMessageById(sent.id)!),
      message: home.getMessageById(sent.id)!
    }
  }

  it('delivers the report of a worker started with --on unchanged', () => {
    const dispatchId = startOnServer(TASK, 'term_worker')
    recordRemoteStart(home, {
      conversationId: link.conversation_id,
      taskId: TASK,
      dispatchId,
      requestKey: KEY,
      peerRunId
    })
    const { result, message } = deliverWorkerDone(dispatchId, { taskId: TASK, dispatchId })
    expect(result).toEqual({ action: 'ignored' })
    expect(message).toMatchObject({ type: 'worker_done', subject: 'done', body: 'report' })
  })

  it('imports and acknowledges a queued report after a pull stops answering', async () => {
    const dispatchId = startOnServer(TASK, 'term_worker')
    const report = queueWorkerDone(dispatchId, { taskId: TASK, dispatchId })
    const stalled = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(stalled.signal)
    const firstPull = Promise.withResolvers<void>()
    const canAnswer = Promise.withResolvers<void>()
    let started = false
    const queued = () => server.listPendingFederationRelay(link.conversation_id, 'to_home')
    const respond = async (method: string, params: unknown): Promise<unknown> => {
      if (method === 'orchestration.peerMailAck') {
        for (const ack of PeerMailAckParams.parse(params).acknowledgments) {
          server.acknowledgeFederationRelay({
            dispatchId: ack.conversationId,
            direction: 'to_home',
            throughSequence: ack.throughSequence
          })
        }
      }
      if (method !== 'orchestration.peerMailPull') {
        return {}
      }
      if (!started) {
        started = true
        firstPull.resolve()
        return new Promise<never>(() => {})
      }
      await canAnswer.promise
      const pending = queued()
      if (pending.length === 0) {
        return new Promise<never>(() => {})
      }
      return {
        items: pending.map((item) => ({
          conversationId: item.dispatch_id,
          sequence: item.sequence,
          messageId: item.message_id,
          kind: item.kind,
          payload: item.payload
        }))
      }
    }
    const runtime = {
      getOrchestrationDb: () => home,
      resolveOrchestrationWorkerServer: async () => SERVER,
      notifyMessageArrived: () => {},
      callOrchestrationWorkerServer: (_id: string, method: string, params: unknown) =>
        respond(method, params)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture supplies the runtime methods used by this paired Run.
    const relay = new PeerMailRelay(runtime as unknown as OrcaRuntimeService, () => ({
      resolve: () => SERVER,
      call: async (_id, method, params) => ({
        id: method,
        ok: true,
        result: await respond(method, params),
        _meta: { runtimeId: 'server' }
      })
    }))
    try {
      relay.ensure()
      await firstPull.promise
      stalled.abort(new Error('Pull deadline expired'))
      await vi.waitFor(() =>
        expect(relay.answerStatus(SERVER.environmentId)?.syncError).toBe(
          'Timed out waiting for orchestration.peerMailPull.'
        )
      )
      canAnswer.resolve()
      await vi.waitFor(() => expect(queued()).toEqual([]), { timeout: 5_000 })
      expect(home.getMessageById(report.id)?.subject).toBe('done')
    } finally {
      relay.stop()
      canAnswer.resolve()
      timeout.mockRestore()
    }
  })

  it("delivers a follow-up's report although its Task exists only on the server", () => {
    startOnServer(TASK, 'term_worker')
    // A send to the finished worker starts its follow-up there under a new Task; this Orca records its Dispatch.
    const followTask = 'task_serveronly01'
    const dispatchId = startOnServer(followTask, 'term_worker_2')
    adoptRemoteAttempt(home, link, { taskId: followTask, dispatchId })
    const { result, message } = deliverWorkerDone(dispatchId, { taskId: followTask, dispatchId })
    expect(home.getTask(followTask)).toBeUndefined()
    expect(result).toEqual({ action: 'ignored' })
    expect(message).toMatchObject({ type: 'worker_done', subject: 'done', body: 'report' })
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
