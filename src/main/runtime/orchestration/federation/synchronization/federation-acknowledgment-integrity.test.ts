import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'

describe('federation acknowledgment integrity', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => db?.close())

  function createReadyAttachment(protocolVersion: number): {
    db: OrchestrationDb
    dispatchId: string
  } {
    db = new OrchestrationDb(':memory:')
    const dispatchId = `ctx_protocol_${protocolVersion}`
    db.remoteAttachments.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId,
      taskId: `task_protocol_${protocolVersion}`,
      homePeerFingerprint: 'home_peer',
      protocolVersion,
      runtimeEpoch: 'worker_epoch',
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: `attach_protocol_${protocolVersion}`,
        method: 'orchestration.federationAttachStart',
        payloadHash: `attach_hash_${protocolVersion}`
      }
    })
    db.remoteAttachments.recordRemoteAttachmentStage({
      dispatchId,
      stage: 'input_accepted',
      state: 'ready'
    })
    return { db, dispatchId }
  }

  function enqueueCompletion(
    target: OrchestrationDb,
    dispatchId: string,
    settleRemoteOutcome?: 'succeeded'
  ) {
    return target.relayQueue.enqueueFederationRelay({
      dispatchId,
      direction: 'to_home',
      kind: 'worker_done',
      payload: JSON.stringify({
        payload: JSON.stringify({
          taskId: dispatchId.replace('ctx_', 'task_'),
          dispatchId,
          outcome: 'succeeded'
        })
      }),
      ...(settleRemoteOutcome ? { settleRemoteOutcome } : {})
    })
  }

  function enqueueQuestion(target: OrchestrationDb, dispatchId: string, messageId: string): void {
    target.relayQueue.enqueueFederationRelay({
      dispatchId,
      direction: 'to_home',
      kind: 'question',
      payload: '{}',
      messageId,
      remoteQuestion: true
    })
  }

  it('rejects a protocol-v3 acknowledgment without a lifecycle verdict atomically', () => {
    const current = createReadyAttachment(3)
    const report = enqueueCompletion(current.db, current.dispatchId)

    expect(() =>
      current.db.relayAcks.acknowledgeFederationRelay({
        dispatchId: current.dispatchId,
        direction: 'to_home',
        throughSequence: report.sequence
      })
    ).toThrowError(expect.objectContaining({ code: 'request_mismatch' }))
    expect(
      current.db.remoteAttachments.getRemoteDispatchAttachment(current.dispatchId)?.state
    ).toBe('ready')
    expect(
      current.db.relayAcks.listPendingFederationRelay(current.dispatchId, 'to_home')
    ).toHaveLength(1)
  })

  it.each([
    { name: 'orca:background-tasks', mark: 1 },
    { name: 'Orca planner', mark: 0 }
  ])('marks a paired answer by the name its server shows: $name', ({ name, mark }) => {
    const current = createReadyAttachment(3)
    enqueueQuestion(current.db, current.dispatchId, 'question_named')

    current.db.remoteQuestions.answerRemoteQuestion({
      messageId: 'question_named',
      dispatchId: current.dispatchId,
      answerMessageId: 'answer_named',
      body: 'Yes',
      senderKnown: true,
      answerSenderReport: { version: 1, name }
    })

    expect(current.db.inbox.getMessageById('answer_named')?.sender_unverified).toBe(mark)
  })

  it('accepts an identical remote answer replay and rejects a conflicting replay', () => {
    const current = createReadyAttachment(3)
    enqueueQuestion(current.db, current.dispatchId, 'question_replay')
    const answer = {
      messageId: 'question_replay',
      dispatchId: current.dispatchId,
      answerMessageId: 'answer_1',
      body: 'Yes'
    }

    current.db.remoteQuestions.answerRemoteQuestion(answer)

    expect(() => current.db.remoteQuestions.answerRemoteQuestion(answer)).not.toThrow()
    expect(() =>
      current.db.remoteQuestions.answerRemoteQuestion({ ...answer, body: 'No' })
    ).toThrowError(expect.objectContaining({ code: 'answer_conflict' }))
  })

  it('keeps one queued report when a retry has proof the first did not, and the first’s', () => {
    const current = createReadyAttachment(4)
    const report = (senderKnown: boolean) =>
      current.db.relayQueue.enqueueFederationRelay({
        dispatchId: current.dispatchId,
        direction: 'to_home',
        kind: 'worker_done',
        payload: JSON.stringify({
          from: 'term_w',
          ...(senderKnown ? { senderKnown } : {}),
          body: 'b'
        })
      })

    const first = report(false)

    expect(report(true)).toEqual(first)
    expect(first.payload).not.toContain('senderKnown')
  })
})
