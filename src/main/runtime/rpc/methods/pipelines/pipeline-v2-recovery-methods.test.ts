import type * as HostRegistry from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPipelineV2RpcTestHarness } from './pipelines-v2.test-support'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { pinPipelineDispatchRequest } from '../../../orchestration/db/runs/pipeline-run-authority'
import { pipelineCandidatePin } from '../../../orchestration/db/dispatch-context/pipeline-candidate-pin'
import { pipelineV2ResponsePorts } from '../../../pipelines/v2/pipeline-v2-response-ports'
import { pipelineV2WorkerPorts } from '../../../pipelines/v2/pipeline-v2-worker-adapter'
import { advancePipelineV2 } from '../../../pipelines/v2/pipeline-v2-execution'
import {
  orchestrationRequest,
  sessionRecord,
  SESSION_X
} from '../../../pipelines/testing/pipeline-session-caller.test-fixture'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_THREAD } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  gatedV2Template,
  fixtureSource,
  fixtureSession,
  v2Mutation
} from '../../../pipelines/v2/pipeline-v2.test-fixture'
const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<typeof HostRegistry>()),
    getStructuredAgentSessionHost: () => hostRef.current
  })
)
let harness: ReturnType<typeof createPipelineV2RpcTestHarness>
beforeEach(() => {
  harness = createPipelineV2RpcTestHarness(hostRef)
})
afterEach(() => {
  harness.store.close()
  harness.h.close()
  vi.restoreAllMocks()
})
const scope = {
  id: 'run-1',
  projectId: 'project-1',
  expectedInstanceId: 'instance-1',
  expectedRuntimeId: 'runtime-v2'
}
const call = (method: string, params: unknown) =>
  harness.dispatcher.dispatch({ id: 'rpc-recovery', authToken: 'test', method, params })

function bindChat(mode?: 'response' | 'report') {
  const { store, ports, h } = harness
  const sessionId = SESSION_X
  const invocationId = 'bound-response'
  const pipelineRunId = 'run-1'
  const run = h.db.createRun({
    ...(mode ? { owner: { kind: 'pipeline' as const, pipelineRunId } } : {}),
    objective: 'Chat snapshot fixture',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const { dispatch } = h.db.createStartingWorkerDispatch({
    taskSpec: 'Fixture',
    taskRunId: run.id,
    startOptions: {},
    creator: { kind: 'system' },
    maxDepth: 2,
    ...(mode ? { pipelineAuthority: { pipelineRunId, invocationId, completionMode: mode } } : {})
  })
  h.db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: formatOrcaSessionAddress(sessionId),
    paneKey: null,
    processIncarnation: null,
    worktreeId: 'workspace',
    effects: [],
    setupState: 'not_applicable'
  })
  h.db.markWorkerDispatchReady(dispatch.id)
  v2Mutation(store, {
    kind: 'reserve',
    invocationId,
    purpose: 'stage',
    sourceRevision: fixtureSource
  })
  v2Mutation(store, {
    kind: 'bind',
    invocationId,
    dispatchId: dispatch.id,
    session: { ...fixtureSession, sessionId }
  })
  store.claimEffect(`pipeline-v2:${invocationId}`)
  Object.assign(ports, pipelineV2ResponsePorts(h.runtime), {
    settlement: pipelineV2WorkerPorts(h.runtime).settlement
  })
  return { invocationId, dispatch, run }
}

const fixtureResult = {
  status: 'result' as const,
  outcomeId: 'done',
  summary: 'Plan complete',
  evidence: {
    stage: 'generic' as const,
    statement: 'Plan recorded',
    rationale: 'Scope covered',
    files: []
  }
}

it.each([undefined, 'report' as const])(
  'only allows manual submit for Chat with a durable report protocol marker (%s)',
  async (mode) => {
    const { h, store, ports, dispatcher } = harness
    const { invocationId, dispatch, run } = bindChat(mode)
    const current = store.getV2('run-1')
    h.records.set(
      SESSION_X,
      sessionRecord(SESSION_X, { location: { workspaceId: current.workspace.id } })
    )
    expect(store.launchReceiptV2(invocationId)).toBeUndefined()
    const submit = await dispatcher.dispatch(
      orchestrationRequest(
        'pipeline.v2.submit',
        {
          id: current.id,
          mutation: {
            requestId: 'attested-submit',
            expectedRevision: current.revision,
            expectedInstanceId: current.workspace.instanceId,
            command: {
              kind: 'submit',
              invocationId,
              dispatchId: dispatch.id,
              inputRevision: current.invocations[0].inputRevision,
              sourceRevision: fixtureSource,
              result: fixtureResult
            }
          }
        },
        { sessionId: SESSION_X }
      )
    )
    if (mode === 'report') {
      expect(submit).toMatchObject({ ok: true })
      expect(pipelineCandidatePin(h.db, dispatch.id)?.digest).toBe(
        store.getV2(current.id).candidates[0].digest
      )
    } else {
      expect(submit).toMatchObject({ ok: false, error: { message: 'pipeline_submission_denied' } })
      expect(pipelineCandidatePin(h.db, dispatch.id)).toBeUndefined()
    }
    expect(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: formatOrcaSessionAddress(SESSION_X),
            to: `run:${run.id}`,
            type: 'worker_done',
            subject: 'Worker report',
            payload: JSON.stringify({
              dispatchId: dispatch.id,
              taskId: dispatch.task_id,
              outcome: 'succeeded'
            })
          },
          { sessionId: SESSION_X }
        )
      )
    ).toMatchObject({ ok: true, result: { lifecycle: { action: 'completed' } } })
    await advancePipelineV2(store, ports, current.id)
    if (mode === 'report') {
      expect(store.getV2(current.id).waitReason).toBe('owner_gate')
    } else {
      expect(store.getV2(current.id)).toMatchObject({
        state: 'reconciliation_required',
        candidates: [],
        activeInvocationId: invocationId
      })
      expect(pipelineCandidatePin(h.db, dispatch.id)).toBeUndefined()
    }
  }
)

it('uses the committed interruption receipt without a Chat host or native mutation', async () => {
  const { store, ports, h } = harness
  const { invocationId, dispatch } = bindChat('response')
  pinPipelineDispatchRequest(h.db, dispatch.id, 'message-1')
  const before = v2Mutation(store, { kind: 'uncertain', reason: 'pipeline_launch_unconfirmed' })
  const observation = {
    requestMessageId: 'message-1',
    clientMessageId: 'message-1',
    turnItemId: 'turn-1',
    category: 'cancellation' as const
  }
  const native = pipelineV2ResponsePorts(h.runtime)
  ports.response = async () => ({ state: 'interrupted', observation })
  ports.completeResponse = async (invocation, observed) => {
    expect(store.getV2('run-1').invocations[0].responseObservation).toEqual(observation)
    await native.completeResponse!(invocation, observed)
    throw new Error('fixture_lost_native_reply')
  }
  const request = {
    ...scope,
    requestId: 'recover-confirmed-interruption',
    expectedRevision: before.revision
  }
  expect(await call('pipeline.v2.reconcile', request)).toMatchObject({ ok: false })
  expect(h.db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
  expect(store.getV2('run-1')).toMatchObject({
    activeInvocationId: invocationId,
    invocations: [{ responseObservation: observation }]
  })
  const invocation = store.getV2('run-1').invocations[0]
  await expect(
    native.responseSettled!(invocation, { ...observation, turnItemId: 'wrong-turn' })
  ).rejects.toThrow('pipeline_response_settlement_unconfirmed')
  const changeGeneration = h.db.db.prepare(
    'UPDATE dispatch_contexts SET consumer_generation = consumer_generation + ? WHERE id = ?'
  )
  changeGeneration.run(1, dispatch.id)
  await expect(native.responseSettled!(invocation, observation)).rejects.toThrow(
    'pipeline_response_dispatch_conflict'
  )
  changeGeneration.run(-1, dispatch.id)
  hostRef.current = null
  ports.completeResponse = native.completeResponse
  ports.response = native.response
  const settle = vi.spyOn(h.db, 'settleWorkerReport')
  expect(await call('pipeline.v2.reconcile', request)).toMatchObject({
    ok: true,
    result: { run: { waitReason: 'interrupted' } }
  })
  expect(store.getV2('run-1').invocations[0].responseObservation).toEqual(observation)
  expect(
    h.db.getAttemptObservationFacts(dispatch.id).filter((fact) => fact.facet === 'worker_report')
  ).toHaveLength(1)
  expect(settle).not.toHaveBeenCalled()
})

it.each(['different item', 'different raw', 'stop before write', 'matching'])(
  'settles the canonical result from one Chat observation across both journals (%s)',
  async (scenario) => {
    const { store, ports, h } = harness
    const { dispatch, invocationId } = bindChat('response')
    const rig = await createQueuedMessageTestRig({ sessionId: SESSION_X })
    try {
      hostRef.current = rig.host
      const requestId = await rig.workingSend()
      await rig.settleAccepted(requestId, 'brief')
      pinPipelineDispatchRequest(h.db, dispatch.id, requestId)
      const turn = {
        provider: 'codex' as const,
        threadId: HOST_TEST_THREAD,
        turnId: 'turn-brief',
        ordinal: 1
      }
      const turnItemId = agentJournalItemKey(turn)
      const provider = rig.providerEvents()
      const publishAnswer = async (ordinal: number, text: string) => {
        provider.appendItem(
          { ...turn, ordinal },
          { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
          { turnScope: { kind: 'turn', turnItemId } }
        )
        provider.publish()
        await rig.host.flushStreamedEvents(SESSION_X)
      }
      await publishAnswer(2, JSON.stringify(fixtureResult))
      provider.appendItem(
        turn,
        {
          kind: 'turn',
          turnId: turn.turnId,
          startedAt: 1,
          completedAt: 2,
          outcome: 'success',
          state: 'completed',
          userItemId: agentJournalSubmissionKey(requestId)
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      provider.publish()
      await rig.host.flushStreamedEvents(SESSION_X)
      const before = v2Mutation(store, { kind: 'uncertain', reason: 'pipeline_launch_unconfirmed' })
      const native = pipelineV2ResponsePorts(h.runtime)
      const initial = await native.response!(before.invocations[0], requestId)
      expect(initial).toMatchObject({ state: 'completed', result: fixtureResult })
      const settle = vi.spyOn(h.db, 'settleWorkerReport')
      ports.response = async (invocation, messageId) => {
        if (store.getV2('run-1').candidates.length > 0) {
          if (scenario === 'different item') {
            await publishAnswer(3, JSON.stringify(fixtureResult))
          } else if (scenario === 'different raw') {
            await publishAnswer(2, JSON.stringify(fixtureResult, null, 2))
          } else if (scenario === 'stop before write') {
            h.db.beginWorkerStop(dispatch.id, 'fixture-stop')
          }
        }
        return native.response!(invocation, messageId)
      }
      const request = {
        ...scope,
        requestId: 'recover-observed-result',
        expectedRevision: before.revision
      }
      if (scenario !== 'matching') {
        expect(await call('pipeline.v2.reconcile', request)).toMatchObject({
          ok: false,
          error: {
            message:
              scenario === 'stop before write'
                ? 'pipeline_response_native_stop'
                : 'pipeline_response_candidate_changed'
          }
        })
        expect(store.getV2('run-1')).toMatchObject({
          state: 'reconciliation_required',
          activeInvocationId: invocationId,
          invocations: [{ responseObservation: initial.observation }]
        })
        expect(h.db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
        if (scenario === 'stop before write') {
          expect(settle).toHaveBeenCalledTimes(1)
        } else {
          expect(settle).not.toHaveBeenCalled()
        }
        expect(h.db.getAttemptObservationFacts(dispatch.id)).toEqual([])
        return
      }
      ports.completeResponse = async (...args) => {
        await native.completeResponse!(...args)
        throw new Error('Fixture lost native reply')
      }
      expect(await call('pipeline.v2.reconcile', request)).toMatchObject({ ok: false })
      const checkpoint = store.getV2('run-1')
      const observation = checkpoint.invocations[0].responseObservation!
      expect(observation).toEqual(initial.observation)
      await expect(
        native.responseSettled!(checkpoint.invocations[0], observation, checkpoint.candidates[0])
      ).resolves.toBe(true)
      hostRef.current = null
      ports.response = native.response
      expect(await call('pipeline.v2.reconcile', request)).toMatchObject({
        ok: true,
        result: { run: { waitReason: 'owner_gate' } }
      })
      expect(settle).toHaveBeenCalledTimes(1)
      expect(store.getV2('run-1').invocations[0].responseObservation).toEqual(observation)
    } finally {
      await rig.dispose()
    }
  }
)

it('recovers the exact ended Chat response after a source-read interruption without another invocation or automatic continuation', async () => {
  const { store, ports } = harness
  v2Mutation(store, {
    kind: 'reserve',
    invocationId: 'response-recovery',
    purpose: 'stage',
    sourceRevision: fixtureSource
  })
  v2Mutation(store, {
    kind: 'bind',
    invocationId: 'response-recovery',
    dispatchId: 'ended-dispatch',
    session: fixtureSession
  })
  store.claimEffect('pipeline-v2:response-recovery')
  store.settleEffect('pipeline-v2:response-recovery', {
    state: 'ready',
    dispatchId: 'ended-dispatch',
    session: fixtureSession,
    responseMessageId: 'message-1'
  })
  const result = {
    status: 'result' as const,
    outcomeId: 'done',
    summary: 'Plan complete',
    evidence: {
      stage: 'generic' as const,
      statement: 'Plan recorded',
      rationale: 'Scope covered',
      files: []
    }
  }
  const observation = {
    requestMessageId: 'message-1',
    clientMessageId: 'message-1',
    turnItemId: 'turn-1',
    responseItemId: 'answer-1',
    rawDigest: 'd'.repeat(64),
    rawResponse: JSON.stringify(result),
    category: 'result' as const
  }
  v2Mutation(store, {
    kind: 'observe_response',
    invocationId: 'response-recovery',
    observation: {
      ...observation,
      category: 'transport_unknown',
      reason: 'pipeline_source_unavailable'
    }
  })
  const unknown = v2Mutation(store, { kind: 'uncertain', reason: 'pipeline_source_unavailable' })
  ports.response = async () => ({ state: 'completed', result, observation })
  const reports: string[] = []
  ports.completeResponse = async (_invocation, _observation, candidate) => {
    reports.push(candidate?.summary ?? 'failed')
  }
  const request = {
    ...scope,
    requestId: 'recover-exact-response',
    expectedRevision: unknown.revision
  }
  expect(await call('pipeline.v2.reconcile', request)).toMatchObject({
    ok: true,
    result: {
      receipt: { kind: 'reconcile', inputRevision: unknown.revision },
      run: { state: 'paused', waitReason: 'owner_gate', usedInvocations: 1 }
    }
  })
  expect(store.getV2('run-1').candidates).toHaveLength(1)
  expect(store.getV2('run-1').invocations[0]).toMatchObject({
    state: 'settled',
    responseObservation: { category: 'result', turnItemId: 'turn-1' },
    responseHistory: [{ category: 'transport_unknown', reason: 'pipeline_source_unavailable' }]
  })
  expect(reports).toEqual(['Plan complete'])
  expect(await call('pipeline.v2.reconcile', request)).toMatchObject({ ok: true })
  expect(reports).toEqual(['Plan complete'])
  expect(store.getV2('run-1').usedInvocations).toBe(1)
})
it('reconciles only a proven settled invocation and retries only through an explicit bounded new visit', async () => {
  const { store, ports } = harness
  store.templatesV2.saveDraft({
    requestId: 'recovery-draft',
    projectId: 'project-1',
    expectedRevision: 0,
    draft: gatedV2Template()
  })
  store.templatesV2.publish({
    requestId: 'recovery-publish',
    projectId: 'project-1',
    draftId: 'development',
    expectedRevision: 1
  })
  v2Mutation(store, {
    kind: 'reserve',
    invocationId: 'uncertain-worker',
    purpose: 'stage',
    sourceRevision: fixtureSource
  })
  v2Mutation(store, {
    kind: 'bind',
    invocationId: 'uncertain-worker',
    dispatchId: 'old-dispatch',
    session: fixtureSession
  })
  const uncertain = v2Mutation(store, { kind: 'uncertain', reason: 'pipeline_launch_unconfirmed' })
  const request = {
    ...scope,
    requestId: 'reconcile-existing',
    expectedRevision: uncertain.revision
  }
  expect(await call('pipeline.v2.reconcile', request)).toMatchObject({
    ok: false,
    error: { message: 'pipeline_reconciliation_required' }
  })
  expect(store.getV2('run-1').revision).toBe(uncertain.revision)
  ports.settlement = async () => 'reported'
  const response = await call('pipeline.v2.reconcile', request)
  expect(response).toMatchObject({
    ok: true,
    result: {
      run: { state: 'waiting_owner', waitReason: 'interrupted', usedInvocations: 1 },
      receipt: { requestId: request.requestId, kind: 'reconcile' }
    }
  })
  expect(await call('pipeline.v2.reconcile', request)).toMatchObject({ ok: true })
  const reconciled = store.getV2('run-1')
  expect(
    await call('pipeline.v2.retry', {
      ...scope,
      requestId: 'retry-stage',
      expectedRevision: reconciled.revision
    })
  ).toMatchObject({
    ok: true,
    result: { run: { state: 'running', stageId: 'plan', visitCount: 2, usedInvocations: 1 } }
  })
  expect(store.getV2('run-1').visits[0].state).toBe('interrupted')
})
