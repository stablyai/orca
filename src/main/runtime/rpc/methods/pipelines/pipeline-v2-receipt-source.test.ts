import type * as HostRegistry from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { expect, it, vi } from 'vitest'
import { createPipelineV2RpcTestHarness } from './pipelines-v2.test-support'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { pinPipelineDispatchRequest } from '../../../orchestration/db/runs/pipeline-run-authority'
import { pipelineV2ResponsePorts } from '../../../pipelines/v2/pipeline-v2-response-ports'
import { pipelineV2WorkerPorts } from '../../../pipelines/v2/pipeline-v2-worker-adapter'
import { pumpPipelineV2 } from '../../../pipelines/v2/pipeline-v2-runtime'
import { SESSION_X } from '../../../pipelines/testing/pipeline-session-caller.test-fixture'
import { pipelineV2TemplateFixture } from '../../../../../shared/pipelines/v2/pipeline-v2.test-fixture'
import { pipelineV2Fingerprint } from '../../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import {
  fixtureSession,
  fixtureSource,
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

it.each([
  ['replay', 'changed'],
  ['replay', 'same'],
  ['pump', 'unavailable'],
  ['pump', 'same'],
  ['initial', 'changed'],
  ['initial', 'changes before adoption'],
  ['pump', 'review commit changed'],
  ['pump', 'binding changes before adoption'],
  ['pump', 'concurrent acceptance']
] as const)(
  'checks source separately from the committed Chat receipt (%s, %s)',
  async (origin, sourceCase) => {
    const template = pipelineV2TemplateFixture()
    const stage = template.stages[0]
    if (stage.kind !== 'agent') {
      throw new Error('Expected fixture agent stage')
    }
    template.stages = [stage]
    stage.outcomes[0].target = { kind: 'finish' }
    const review = sourceCase === 'review commit changed'
    if (review) {
      stage.independent = true
      stage.evidenceSchema = 'review'
    }
    const { h, store, ports, dispatcher } = createPipelineV2RpcTestHarness(hostRef, template)
    try {
      const invocationId = 'plan-chat'
      const pipelineRunId = 'run-1'
      const reviewCommit = 'b'.repeat(40)
      const candidateSource = review ? fixtureSource : 'c'.repeat(64)
      const result = {
        status: 'result' as const,
        outcomeId: 'done',
        summary: 'Plan complete',
        evidence: review
          ? { stage: 'review' as const, findings: [] }
          : { stage: 'generic' as const, statement: 'Plan', rationale: 'Scope covered', files: [] }
      }
      const observation = {
        requestMessageId: 'chat-request',
        clientMessageId: 'chat-request',
        turnItemId: 'root-turn',
        responseItemId: 'assistant-response',
        rawDigest: pipelineV2Fingerprint(JSON.stringify(result)),
        category: 'result' as const
      }
      const { id: runId } = h.db.createRun({
        owner: { kind: 'pipeline', pipelineRunId },
        objective: 'Chat receipt fixture',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      const { dispatch } = h.db.createStartingWorkerDispatch({
        taskSpec: 'Fixture',
        taskRunId: runId,
        startOptions: {},
        creator: { kind: 'system' },
        maxDepth: 2,
        pipelineAuthority: { pipelineRunId, invocationId, completionMode: 'response' }
      })
      h.db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle: formatOrcaSessionAddress(SESSION_X),
        paneKey: null,
        processIncarnation: null,
        worktreeId: 'workspace',
        effects: [],
        setupState: 'not_applicable'
      })
      h.db.markWorkerDispatchReady(dispatch.id)
      pinPipelineDispatchRequest(h.db, dispatch.id, observation.requestMessageId)
      const reserved = v2Mutation(store, {
        kind: 'reserve',
        invocationId,
        purpose: 'stage',
        sourceRevision: fixtureSource,
        reviewCommit
      })
      v2Mutation(store, {
        kind: 'bind',
        invocationId,
        dispatchId: dispatch.id,
        session: { ...fixtureSession, sessionId: SESSION_X }
      })
      const native = pipelineV2ResponsePorts(h.runtime)
      const nativeWrites = vi.spyOn(h.db, 'settleWorkerReport')
      Object.assign(ports, native, { settlement: pipelineV2WorkerPorts(h.runtime).settlement })
      ports.sourceRevision = async () => candidateSource
      let expectedRevision = store.getV2(pipelineRunId).revision
      const reconcile = () =>
        dispatcher.dispatch({
          id: 'rpc-adopt',
          authToken: 'test',
          method: 'pipeline.v2.reconcile',
          params: {
            id: pipelineRunId,
            projectId: 'project-1',
            expectedInstanceId: 'instance-1',
            expectedRuntimeId: 'runtime-v2',
            requestId: 'adopt-result',
            expectedRevision
          }
        })
      if (origin === 'replay') {
        expectedRevision = v2Mutation(store, { kind: 'uncertain', reason: 'fixture_cut' }).revision
        ports.response = async () => ({ state: 'completed', observation, result })
        ports.completeResponse = async (...args) => {
          await native.completeResponse!(...args)
          throw new Error('Fixture lost native reply')
        }
        expect(await reconcile()).toMatchObject({ ok: false })
        expect(store.receiptV2(pipelineRunId, 'adopt-result')).toBeTruthy()
      } else {
        v2Mutation(store, { kind: 'observe_response', invocationId, observation })
        const checkpoint = v2Mutation(store, {
          kind: 'submit',
          invocationId,
          dispatchId: dispatch.id,
          inputRevision: reserved.invocations[0].inputRevision,
          sourceRevision: candidateSource,
          result
        })
        await native.completeResponse!(
          checkpoint.invocations[0],
          observation,
          checkpoint.candidates[0]
        )
        if (origin === 'initial') {
          expectedRevision = v2Mutation(store, {
            kind: 'uncertain',
            reason: 'fixture_cut'
          }).revision
        }
      }
      const nativeFacts = h.db.getAttemptObservationFacts(dispatch.id)
      expect(nativeFacts.map((fact) => fact.facet)).toEqual(['worker_report'])
      expect(h.db.getDispatchContextById(dispatch.id)?.status).toBe('completed')
      const [candidate] = store.getV2(pipelineRunId).candidates
      expect(candidate.sourceRevision).toBe(candidateSource)
      hostRef.current = null
      ports.response = vi.fn(native.response!)
      ports.completeResponse = native.completeResponse
      const launch = vi.spyOn(ports, 'startInvocation')
      let sourceReads = 0
      ports.sourceRevision = async () => {
        sourceReads++
        if (sourceCase === 'unavailable') {
          throw new Error('Fixture source unreadable')
        }
        if (
          sourceCase === 'changed' ||
          (sourceCase === 'changes before adoption' && sourceReads > 1)
        ) {
          return 'd'.repeat(64)
        }
        if (sourceCase === 'binding changes before adoption') {
          h.db.db
            .prepare(
              'UPDATE dispatch_contexts SET consumer_generation = consumer_generation + 1 WHERE id = ?'
            )
            .run(dispatch.id)
        }
        if (sourceCase === 'concurrent acceptance') {
          v2Mutation(store, { kind: 'settle', invocationId })
        }
        return candidateSource
      }
      if (review) {
        ports.reviewCommit = vi.fn(async () => 'd'.repeat(40))
      }
      const accepted = sourceCase === 'same' || sourceCase === 'concurrent acceptance'
      const failure =
        sourceCase === 'binding changes before adoption'
          ? 'pipeline_response_dispatch_conflict'
          : sourceCase === 'unavailable'
            ? 'pipeline_source_unavailable'
            : 'pipeline_source_changed'
      if (origin === 'pump') {
        await pumpPipelineV2(h.runtime.pipelineRuntime)
      } else {
        expect(await reconcile()).toMatchObject(
          accepted ? { ok: true } : { ok: false, error: { message: failure } }
        )
      }
      const after = store.getV2(pipelineRunId)
      expect(after.state).toBe(accepted ? 'completed' : 'reconciliation_required')
      expect(after.visits[0].acceptedCandidateId).toBe(accepted ? candidate.id : undefined)
      expect(after.activeInvocationId).toBe(accepted ? undefined : invocationId)
      if (origin === 'pump' && !accepted) {
        expect(after.reason).toBe(failure)
      }
      if (review) {
        expect(ports.reviewCommit).toHaveBeenCalledOnce()
      } else {
        expect(sourceReads).toBeGreaterThan(0)
      }
      expect(after.candidates).toEqual([candidate])
      expect(after.invocations[0].responseObservation).toEqual(observation)
      expect(h.db.getAttemptObservationFacts(dispatch.id)).toEqual(nativeFacts)
      expect(nativeWrites).toHaveBeenCalledOnce()
      expect(launch).not.toHaveBeenCalled()
      expect(ports.response).not.toHaveBeenCalled()
    } finally {
      store.close()
      h.close()
      vi.restoreAllMocks()
    }
  }
)
