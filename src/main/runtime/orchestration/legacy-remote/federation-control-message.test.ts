import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import {
  encodeFederatedControlMessage,
  importFederatedControlMessage
} from './federation-control-message'

let db: OrchestrationDb | undefined

afterEach(() => db?.close())

it.each([
  { from: 'orca:items', mark: 1 },
  { from: 'Orca:Other', mark: 1 },
  { from: 'run:run-home', mark: 0 }
])('marks mail from a paired home named $from by the name', ({ from, mark }) => {
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'o',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: null
  })
  db.remoteAttachments.createRemoteDispatchAttachment({
    runId: run.id,
    dispatchId: 'ctx_paired',
    taskId: 'task_paired',
    homePeerFingerprint: 'home_peer',
    protocolVersion: 2,
    runtimeEpoch: 'worker_epoch',
    mutationReceipt: {
      callerFingerprint: 'home_peer',
      requestId: 'attach',
      method: 'orchestration.federationAttachStart',
      payloadHash: 'hash'
    }
  })

  importFederatedControlMessage(db, {
    dispatchId: 'ctx_paired',
    messageId: 'msg_control',
    payload: encodeFederatedControlMessage({
      from,
      senderKnown: true,
      subject: 's',
      body: 'b',
      type: 'status',
      priority: 'normal',
      threadId: null,
      payload: null
    })
  })

  expect(db.inbox.getMessageById('msg_control')?.sender_unverified).toBe(mark)
})
