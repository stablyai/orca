import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'
import { eraseRpcMethods, isStreamingMethod } from '../../rpc/core'
import { PIPELINE_V2_WORKER_METHODS } from '../../rpc/methods/pipelines/pipeline-v2-worker-methods'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
import type { PipelineV2ResponseObservation } from '../../../../shared/pipelines/v2/pipeline-v2-response-observation'
import { PipelineStore } from '../pipeline-store'
import { pinPipelineDispatchRequest } from '../../orchestration/db/runs/pipeline-run-authority'
import { advancePipelineV2 } from './pipeline-v2-execution'
import { pipelineV2ResponsePorts } from './pipeline-v2-response-ports'
import { pipelineV2WorkerPorts } from './pipeline-v2-worker-adapter'
import { AGENT_PROMPT_STALLED_ERROR } from '../../terminal/input/agent-prompt-submission-verification'
import {
  fixtureSession,
  fixtureSource,
  gatedV2Template,
  pipelineV2AdmissionFixture,
  v2Mutation
} from './pipeline-v2.test-fixture'

const sessionId = createOrcaSessionId(() => 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa')
const address = formatOrcaSessionAddress(sessionId)
const session = { ...fixtureSession, sessionId }
const invocationId = 'run-1:invocation:1'
const observation: PipelineV2ResponseObservation = {
  requestMessageId: 'pinned-brief',
  clientMessageId: 'accepted-brief',
  turnItemId: 'root-turn',
  responseItemId: 'answer-1',
  rawDigest: 'd'.repeat(64),
  category: 'result'
}
const result = {
  status: 'result' as const,
  outcomeId: 'done',
  summary: 'Plan ready',
  evidence: { stage: 'generic' as const, statement: 'Plan', rationale: 'Local fixture', files: [] }
}

function setup(nativePath: string, completionMode: 'response' | 'report' = 'response') {
  const rpc = createOrchestrationRpcHarness()
  const { db, runtime, ctx } = rpc.setup(false, null, nativePath)
  const run = db.createRun({
    objective: 'Fixture',
    owner: { kind: 'pipeline', pipelineRunId: 'run-1' },
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const { dispatch, task } = db.createStartingWorkerDispatch({
    taskSpec: 'Produce fixture evidence',
    taskRunId: run.id,
    startOptions: {},
    creator: { kind: 'system' },
    maxDepth: 2,
    pipelineAuthority: { pipelineRunId: 'run-1', invocationId, completionMode }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: completionMode === 'response' ? address : 'term_coord',
    paneKey: completionMode === 'response' ? null : rpc.coordinatorPaneKey,
    processIncarnation: completionMode === 'response' ? null : 'runtime_test:term_coord:1',
    worktreeId: 'workspace',
    effects: [],
    setupState: 'not_applicable'
  })
  db.markWorkerDispatchReady(dispatch.id)
  const asWorker = {
    ...ctx,
    orchestrationCaller: {
      address,
      orcaSessionId: sessionId,
      sessionId,
      terminalHandle: null,
      paneKey: null,
      workspaceId: 'repo::/project/task'
    }
  }
  return { rpc, db, runtime, run, dispatch, task, ctx, asWorker }
}

it('admits the exact observed result after reopening both journals and fences the attested assignee’s generic report', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pipeline-response-'))
  const h = setup(join(dir, 'orchestration.db'))
  const pipelinePath = join(dir, 'pipeline.db')
  let store = new PipelineStore(pipelinePath)
  try {
    store.createV2(pipelineV2AdmissionFixture(gatedV2Template()))
    const reserved = v2Mutation(store, {
      kind: 'reserve',
      invocationId,
      purpose: 'stage',
      sourceRevision: fixtureSource
    })
    v2Mutation(store, { kind: 'bind', invocationId, dispatchId: h.dispatch.id, session })
    const msg = h.db.insertMessage({
      runId: h.run.id,
      from: 'fixture',
      to: `dispatch:${h.dispatch.id}`,
      type: 'status',
      subject: 'Dispatch mail',
      body: ''
    })
    expect(
      await h.rpc.call('orchestration.check', { terminal: address }, h.asWorker)
    ).toMatchObject({ messages: [{ id: msg.id }] })
    expect(
      await h.rpc.call(
        'orchestration.send',
        {
          from: address,
          type: 'worker_done',
          subject: 'Generic report',
          payload: JSON.stringify({
            dispatchId: h.dispatch.id,
            taskId: h.task.id,
            outcome: 'succeeded'
          })
        },
        h.asWorker
      )
    ).toMatchObject({ lifecycle: { action: 'rejected', code: 'inactive_dispatch' } })
    expect(h.db.getTask(h.task.id)?.status).toBe('dispatched')
    const command = {
      kind: 'submit' as const,
      invocationId,
      dispatchId: h.dispatch.id,
      inputRevision: reserved.invocations[0].inputRevision,
      sourceRevision: fixtureSource,
      result
    }
    const submit = eraseRpcMethods(PIPELINE_V2_WORKER_METHODS).find(
      (method) => method.name === 'pipeline.v2.submit'
    )
    if (!submit || isStreamingMethod(submit)) {
      throw new Error('Missing pipeline submit method')
    }
    const before = store.getV2('run-1')
    Object.defineProperty(h.runtime, 'pipelineRuntime', {
      value: { store, assertWorkspace: async () => {} }
    })
    await expect(
      submit.handler(
        submit.params!.parse({
          id: before.id,
          mutation: {
            command,
            requestId: 'generic-submit',
            expectedRevision: before.revision,
            expectedInstanceId: before.workspace.instanceId
          }
        }),
        h.asWorker
      )
    ).rejects.toThrow('pipeline_submission_denied')
    expect(store.getV2('run-1').revision).toBe(before.revision)
    v2Mutation(store, { kind: 'observe_response', invocationId, observation })
    const candidateRun = v2Mutation(store, command)
    const invocation = candidateRun.invocations[0]
    const candidate = candidateRun.candidates[0]
    expect(await pipelineV2WorkerPorts(h.runtime).settlement(invocation, candidate)).toBe('unknown')
    const complete = pipelineV2ResponsePorts(h.runtime).completeResponse!
    await expect(complete(invocation, observation, candidate)).rejects.toThrow(
      'pipeline_response_settlement_unconfirmed'
    )
    pinPipelineDispatchRequest(h.db, h.dispatch.id, observation.requestMessageId)
    await expect(
      complete(invocation, { ...observation, requestMessageId: 'other-brief' }, candidate)
    ).rejects.toThrow('pipeline_response_dispatch_conflict')
    await complete(invocation, observation, candidate)
    store.close()
    const reopened = h.rpc.reopenDatabase()
    store = new PipelineStore(pipelinePath)
    const ports = pipelineV2ResponsePorts(h.runtime)
    await expect(
      ports.completeResponse!(invocation, { ...observation, responseItemId: 'answer-2' }, candidate)
    ).rejects.toThrow('pipeline_response_settlement_unconfirmed')
    await advancePipelineV2(
      store,
      {
        ...pipelineV2WorkerPorts(h.runtime),
        ...ports,
        response: async () => {
          throw new Error('Closed Chat host')
        },
        sourceRevision: async () => fixtureSource,
        reviewCommit: async () => fixtureSource,
        checks: async () => {
          throw new Error('Unexpected check')
        }
      },
      'run-1'
    )
    expect(
      reopened
        .getAttemptObservationFacts(h.dispatch.id)
        .filter((fact) => fact.facet === 'worker_report')
    ).toHaveLength(1)
    expect(store.getV2('run-1')).toMatchObject({
      waitReason: 'owner_gate',
      pendingDecision: { candidateDigest: candidate.digest }
    })
  } finally {
    store.close()
    h.rpc.cleanup()
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each([
  {
    reason: 'failed report for a blocked candidate',
    circuit: false,
    blocked: true,
    settlement: 'failed'
  },
  {
    reason: 'failed report for a result',
    circuit: false,
    blocked: false,
    settlement: 'failed'
  },
  {
    reason: 'circuit break followed by a late failed report',
    circuit: true,
    blocked: true,
    settlement: 'circuit_broken'
  }
])(
  'classifies terminal completion from its report provenance ($reason)',
  async ({ circuit, blocked, settlement }) => {
    const h = setup(':memory:', 'report')
    const store = new PipelineStore(':memory:')
    try {
      store.createV2(pipelineV2AdmissionFixture(gatedV2Template()))
      const terminal = {
        ...fixtureSession,
        kind: 'terminal',
        sessionId: 'term_coord',
        paneKey: h.rpc.coordinatorPaneKey
      }
      const reserved = v2Mutation(store, {
        kind: 'reserve',
        invocationId,
        purpose: 'stage',
        sourceRevision: fixtureSource
      })
      v2Mutation(store, {
        kind: 'bind',
        invocationId,
        dispatchId: h.dispatch.id,
        session: terminal
      })
      const submitted = v2Mutation(store, {
        kind: 'submit',
        invocationId,
        dispatchId: h.dispatch.id,
        inputRevision: reserved.invocations[0].inputRevision,
        sourceRevision: fixtureSource,
        result: blocked
          ? { status: 'blocked', summary: 'Waiting', reason: 'Missing fixture input' }
          : result
      })
      if (circuit) {
        h.db.db
          .prepare('UPDATE dispatch_contexts SET failure_count = 2 WHERE id = ?')
          .run(h.dispatch.id)
        h.db.failDispatch(h.dispatch.id, AGENT_PROMPT_STALLED_ERROR, { workerProcessExited: true })
        expect(h.db.getDispatchContextById(h.dispatch.id)?.status).toBe('circuit_broken')
      }
      const report = h.rpc.call(
        'orchestration.send',
        {
          from: 'term_coord',
          type: 'worker_done',
          subject: 'Terminal report',
          payload: JSON.stringify({
            dispatchId: h.dispatch.id,
            taskId: h.task.id,
            outcome: 'failed'
          })
        },
        h.ctx
      )
      await (circuit
        ? expect(report).resolves.toMatchObject({
            lifecycle: { action: 'rejected', code: 'inactive_dispatch' }
          })
        : expect(report).resolves.toMatchObject({ lifecycle: { action: 'failed' } }))
      const worker = pipelineV2WorkerPorts(h.runtime)
      expect(await worker.settlement(submitted.invocations[0], submitted.candidates[0])).toBe(
        settlement
      )
    } finally {
      store.close()
      h.rpc.cleanup()
    }
  }
)

it.each([true, false])(
  'fences an observed interruption after native stop (confirmed: %s)',
  async (confirmed) => {
    const h = setup(':memory:')
    try {
      const invocation = {
        id: invocationId,
        stageId: 'plan',
        visitId: 'visit',
        purpose: 'stage' as const,
        inputRevision: 0,
        sourceRevision: fixtureSource,
        discussionRevision: 0,
        state: 'running' as const,
        session,
        dispatchId: h.dispatch.id
      }
      const worker = pipelineV2WorkerPorts(h.runtime)
      const complete = pipelineV2ResponsePorts(h.runtime).completeResponse!
      pinPipelineDispatchRequest(h.db, h.dispatch.id, observation.requestMessageId)
      h.db.beginWorkerStop(h.dispatch.id, 'fixture-runtime')
      const interrupted = { ...observation, category: 'cancellation' as const }
      await expect(complete(invocation, interrupted)).rejects.toThrow(
        'pipeline_response_native_stop'
      )
      if (confirmed) {
        h.db.settleWorkerStop(h.dispatch.id)
        expect(await worker.settlement(invocation, undefined, true)).toBe('stopped')
        await expect(complete(invocation, interrupted)).rejects.toThrow(
          'pipeline_response_native_stop'
        )
      } else {
        h.db.markWorkerStopUnknown(h.dispatch.id, 'fixture stop outcome lost')
        expect(await worker.settlement(invocation, undefined, true)).toBe('unknown')
        h.db.abandonWorkerDispatch(h.dispatch.id, 'fixture-runtime')
        expect(await worker.settlement(invocation, undefined, true)).toBe('unknown')
        await expect(complete(invocation, interrupted)).rejects.toThrow(
          'pipeline_response_settlement_unconfirmed'
        )
      }
      expect(h.db.getAttemptObservationFacts(h.dispatch.id)).toEqual([])
    } finally {
      h.rpc.cleanup()
    }
  }
)
