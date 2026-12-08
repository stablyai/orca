import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { readWorkerReportFile } from '../messages/worker-report-file'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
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

  /** Sends a worker report on the server, imports everything it queued home, and rereads it here. */
  function deliverReport(
    dispatchId: string,
    payload: {
      taskId: string
      dispatchId: string
      reportPath?: string
      reportContentBase64?: string
    },
    type: 'worker_done' | 'status' = 'worker_done'
  ) {
    const sent = server.insertMessage({
      from: 'term_worker',
      to: `run:${peerRunId}`,
      subject: 'done',
      body: 'report',
      type,
      payload: JSON.stringify({ ...payload, outcome: 'succeeded' }),
      runId: peerRunId,
      senderDispatchId: dispatchId
    })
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
    const contentBase64 = Buffer.alloc(512 * 1024, 'R').toString('base64')
    const { result, message } = deliverReport(dispatchId, {
      taskId: TASK,
      dispatchId,
      reportPath: 'worker-only/report.bin',
      reportContentBase64: contentBase64
    })
    expect(readWorkerReportFile(home, message.id)).toMatchObject({
      dispatchId,
      contentBase64
    })
    expect(result).toEqual({ action: 'ignored' })
    expect(message).toMatchObject({ type: 'worker_done', subject: 'done', body: 'report' })
    const late = deliverReport(
      dispatchId,
      {
        taskId: TASK,
        dispatchId,
        reportPath: 'worker-only/late.txt',
        reportContentBase64: 'bGF0ZQ=='
      },
      'status'
    )
    expect(late.message.type).toBe('status')
    expect(readWorkerReportFile(home, late.message.id)).toMatchObject({
      dispatchId,
      reportPath: 'worker-only/late.txt',
      contentBase64: 'bGF0ZQ=='
    })
  })

  it("delivers a follow-up's report although its Task exists only on the server", () => {
    startOnServer(TASK, 'term_worker')
    // A send to the finished worker starts its follow-up there under a new Task; this Orca records its Dispatch.
    const followTask = 'task_serveronly01'
    const dispatchId = startOnServer(followTask, 'term_worker_2')
    adoptRemoteAttempt(home, link, { taskId: followTask, dispatchId })
    const { result, message } = deliverReport(dispatchId, { taskId: followTask, dispatchId })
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
      deliverReport(dispatchId, { taskId: TASK, dispatchId: 'ctx_nowhere' }).result
    ).toMatchObject({ action: 'rejected', code: 'unknown_dispatch' })
    expect(deliverReport(dispatchId, { taskId: 'task_nowhere', dispatchId }).result).toMatchObject({
      action: 'rejected',
      code: 'unknown_task'
    })
  })
})
