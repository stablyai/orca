import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { TerminalWorkerTurnStops } from '../../workers/turn-stops/terminal-worker-turn-stops'
import {
  parseFederatedLifecycle,
  parseRelayedMessage
} from '../../legacy-remote-home/federation-sync-message'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'

describe('federation acknowledgment integrity', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => db?.close())

  function createAttachment(protocolVersion: number): {
    db: OrchestrationDb
    dispatchId: string
  } {
    db = new OrchestrationDb(':memory:')
    const dispatchId = `ctx_protocol_${protocolVersion}`
    db.createRemoteDispatchAttachment({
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
    return { db, dispatchId }
  }

  function createReadyAttachment(protocolVersion: number) {
    const { db, dispatchId } = createAttachment(protocolVersion)
    db.recordRemoteAttachmentStage({
      dispatchId,
      stage: 'input_accepted',
      state: 'ready'
    })
    return { db, dispatchId }
  }

  it.each(['done', 'working', 'usage-limit'] as const)(
    'routes a Codex terminal worker’s failed turn from %s',
    async (mode) => {
      const { db, dispatchId } = createAttachment(3)
      const taskId = 'task_protocol_3'
      const paneKey = 'tab:11111111-1111-4111-8111-111111111111'
      const handle = 'term_worker'
      db.prepareRemoteAttachmentAuthority({
        dispatchId,
        paneKey,
        processIncarnation: 'worker:1',
        terminalHandle: handle,
        worktreeId: 'test-workspace',
        setupState: 'not_applicable',
        effects: []
      })
      db.markRemoteAttachmentReady(dispatchId)
      let state: 'done' | 'working' = mode === 'working' ? 'working' : 'done'
      const stops = new TerminalWorkerTurnStops({
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: () => {},
        readHookRow: () => ({
          agentType: 'codex',
          paneKey,
          connectionId: null,
          prompt: '',
          receivedAt: 10,
          stateStartedAt: 10,
          state,
          mainAgent: {
            state: 'done',
            outcome: 'failure',
            stateStartedAt: 10,
            failure:
              mode === 'usage-limit'
                ? { error: 'usage_limit_exceeded', message: 'You have hit your usage limit.' }
                : { error: 'response_stream_disconnected', message: 'The provider stream closed.' }
          }
        }),
        setTimer: () => ({ cancel: () => {} }),
        getHandle: () => handle,
        getProcessIncarnation: () => 'worker:1',
        readScreen: async () => ({
          handle,
          tail: ['The provider stream closed.'],
          status: 'running',
          truncated: false,
          nextCursor: null
        }),
        takeOpenApproval: async () => null,
        markApprovalReported: () => {}
      })

      await stops.reportRestingPane(paneKey)
      const first = db.listPendingFederationRelay(dispatchId, 'to_home')
      if (mode === 'usage-limit') {
        expect(first.map((relay) => relay.kind)).toEqual(['escalation'])
        expect(db.getRemoteDispatchAttachment(dispatchId)?.state).toBe('ready')
        return
      }
      expect(first.map((relay) => relay.kind)).toEqual(['worker_done'])
      state = 'done'
      await stops.reportRestingPane(paneKey)
      const relays = db.listPendingFederationRelay(dispatchId, 'to_home')
      expect(relays).toHaveLength(1)
      const relay = relays[0]!
      expect(relay.kind).toBe('worker_done')
      expect(
        parseFederatedLifecycle(
          parseRelayedMessage(relay.payload),
          relay.message_id,
          dispatchId,
          taskId
        )
      ).toMatchObject({
        kind: 'worker_report',
        taskId,
        outcome: 'failed'
      })
      expect(db.getRemoteDispatchAttachment(dispatchId)?.state).toBe('ready')
      db.acknowledgeFederationRelay({
        dispatchId,
        direction: 'to_home',
        throughSequence: relay.sequence,
        settleRemoteReports: [{ sequence: relay.sequence, outcome: 'failed' }]
      })
      expect(db.getRemoteDispatchAttachment(dispatchId)?.state).toBe('failed')
    }
  )

  function enqueueCompletion(
    target: OrchestrationDb,
    dispatchId: string,
    settleRemoteOutcome?: 'succeeded'
  ) {
    return target.enqueueFederationRelay({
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
    target.enqueueFederationRelay({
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
      current.db.acknowledgeFederationRelay({
        dispatchId: current.dispatchId,
        direction: 'to_home',
        throughSequence: report.sequence
      })
    ).toThrowError(expect.objectContaining({ code: 'request_mismatch' }))
    expect(current.db.getRemoteDispatchAttachment(current.dispatchId)?.state).toBe('ready')
    expect(current.db.listPendingFederationRelay(current.dispatchId, 'to_home')).toHaveLength(1)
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

    current.db.answerRemoteQuestion(answer)

    expect(() => current.db.answerRemoteQuestion(answer)).not.toThrow()
    expect(() => current.db.answerRemoteQuestion({ ...answer, body: 'No' })).toThrowError(
      expect.objectContaining({ code: 'answer_conflict' })
    )
  })
})
