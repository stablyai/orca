import { afterEach, expect, it, vi } from 'vitest'
import { eraseRpcMethods, isStreamingMethod } from '../../rpc/core'
import { PIPELINE_V2_WORKER_METHODS } from '../../rpc/methods/pipelines/pipeline-v2-worker-methods'
import { pipelineCandidatePin } from '../../orchestration/db/dispatch-context/pipeline-candidate-pin'
import { reconcileLifecycleMessage } from '../../orchestration/workers/lifecycle/lifecycle-reconciliation'
import { createOrchestrationWorkerReleaseHarness } from '../testing/pipeline-worker-release.test-fixture'
import { getWorkerTerminalAutoReleaseScheduler } from '../../orchestration/terminal-authority/release/worker-terminal-auto-release-scheduler'
import { PipelineStore } from '../pipeline-store'
import { pipelineV2WorkerPorts } from './pipeline-v2-worker-adapter'
import { advancePipelineV2 } from './pipeline-v2-execution'
import {
  gatedV2Template,
  pipelineV2AdmissionFixture,
  fixtureSource,
  v2Mutation
} from './pipeline-v2.test-fixture'

const h = createOrchestrationWorkerReleaseHarness()
afterEach(() => {
  getWorkerTerminalAutoReleaseScheduler(h.runtime).clear()
  h.cleanup()
})
it.each(['pinned', 'report first', 'old submit reply lost', 'assignment changed'])(
  'orders attested submit and native report before acceptance (%s)',
  async (scenario) => {
    const reportFirst = scenario === 'report first'
    h.setup()
    const store = new PipelineStore(':memory:')
    try {
      const admission = pipelineV2AdmissionFixture(gatedV2Template())
      admission.workspace.id = 'repo::worktree'
      admission.effectiveExecutors.plan.surface = 'terminal'
      admission.effectiveExecutors.plan.permissionMode = 'own'
      const run = store.createV2(admission)
      const stage = run.definition.stages[0]
      if (stage.kind !== 'agent') {
        throw new Error('Expected agent stage')
      }
      let observedModel = 'fixture-model-b'
      let launchAllowed = true
      let disableDuringObservation = false
      const ports = pipelineV2WorkerPorts(
        h.runtime,
        async (request) => {
          launchAllowed = !disableDuringObservation
          return { ...request.executor, permissionMode: 'own', model: observedModel }
        },
        () => {
          if (!launchAllowed) {
            throw new Error('pipeline_definition_disabled')
          }
        }
      )
      const start = async (purpose: 'stage' | 'discussion') => {
        const before = store.getV2(run.id)
        const invocationId = purpose
        const reserved = before.invocations.some((value) => value.id === invocationId)
          ? before
          : v2Mutation(store, {
              kind: 'reserve',
              invocationId,
              purpose,
              sourceRevision: fixtureSource,
              ...(purpose === 'discussion'
                ? { pin: before.pendingDecision, message: 'Explain rollback' }
                : {})
            })
        const invocation = reserved.invocations.at(-1)!
        return ports.startInvocation(
          {
            runId: run.id,
            workspace: run.workspace,
            invocation,
            stage,
            executor: run.effectiveExecutors.plan,
            ...(purpose === 'discussion' ? { previousSession: before.invocations[0].session } : {})
          },
          'Provide stage evidence',
          (binding) => {
            v2Mutation(store, { kind: 'bind', invocationId, ...binding })
          }
        )
      }
      const first = await start('stage')
      expect(first).toMatchObject({
        state: 'ready',
        session: { kind: 'terminal', terminalHandle: 'term_worker' }
      })
      expect(first.session?.paneKey).toBe(h.workerPaneKey)
      const invocation = store.getV2(run.id).invocations[0]
      const dispatch = h.db.getDispatchContextById(invocation.dispatchId!)!
      expect(h.db.getRun(dispatch.run_id)?.coordinator_handle).toBeNull()
      expect(
        h.db.db
          .prepare(
            'SELECT pipeline_run_id, invocation_id FROM pipeline_run_authorities WHERE run_id = ?'
          )
          .get(dispatch.run_id)
      ).toEqual({ pipeline_run_id: run.id, invocation_id: invocation.id })
      const current = store.getV2(run.id)
      const command = {
        kind: 'submit',
        invocationId: invocation.id,
        dispatchId: dispatch.id,
        inputRevision: invocation.inputRevision,
        sourceRevision: fixtureSource,
        result: {
          status: 'result',
          outcomeId: 'done',
          summary: 'Plan ready',
          evidence: {
            stage: 'generic',
            statement: 'Plan',
            rationale: 'Steps documented',
            files: []
          }
        }
      }
      const enteredSource = h.deferred<void>()
      const resumeSource = h.deferred<void>()
      const v2Ports = {
        ...ports,
        sourceRevision: async () => {
          enteredSource.resolve()
          if (reportFirst) {
            await resumeSource.promise
          }
          return fixtureSource
        },
        reviewCommit: async () => fixtureSource,
        checks: async () => {
          throw new Error('Unexpected check')
        }
      }
      Object.defineProperty(h.runtime, 'pipelineRuntime', {
        value: { store, v2Ports, assertWorkspace: async () => {}, wake: () => {} }
      })
      vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue({
        terminalHandle: 'term_worker',
        paneKey: h.workerPaneKey,
        processIncarnation: 'runtime_test:term_worker:1',
        launchTokenHash: 'fixture-token',
        hostScope: { kind: 'local', hostId: 'local' }
      })
      const submitMethod = eraseRpcMethods(PIPELINE_V2_WORKER_METHODS).find(
        (method) => method.name === 'pipeline.v2.submit'
      )
      if (!submitMethod || isStreamingMethod(submitMethod)) {
        throw new Error('No submit method')
      }
      const mutation = {
        command,
        requestId: 'fixture-submit',
        expectedRevision: current.revision,
        expectedInstanceId: current.workspace.instanceId
      }
      const input = submitMethod.params!.parse({ id: run.id, mutation })
      const submit = () =>
        submitMethod.handler(input, {
          runtime: h.runtime,
          orchestrationCompatibilityEvidence: { terminalHandle: 'term_worker' }
        })
      const sendReport = () =>
        h.call('orchestration.send', {
          from: 'term_worker',
          to: `run:${dispatch.run_id}`,
          type: 'worker_done',
          subject: 'Stage complete',
          body: 'Plan ready',
          payload: JSON.stringify({
            taskId: dispatch.task_id,
            dispatchId: dispatch.id,
            outcome: 'succeeded'
          })
        })
      if (reportFirst) {
        const rejected = expect(submit()).rejects.toThrow('pipeline_candidate_dispatch_inactive')
        await enteredSource.promise
        expect(await sendReport()).toMatchObject({ lifecycle: { action: 'completed' } })
        resumeSource.resolve()
        await rejected
        expect(pipelineCandidatePin(h.db, dispatch.id)?.digest).toBeNull()
        expect(store.getV2(run.id).candidates).toHaveLength(1)
        await advancePipelineV2(store, v2Ports, run.id)
        expect(store.getV2(run.id)).toMatchObject({ state: 'reconciliation_required' })
        await expect(submit()).rejects.toThrow('pipeline_candidate_dispatch_inactive')
        return
      }
      if (scenario === 'old submit reply lost') {
        h.db.db
          .prepare('DELETE FROM pipeline_run_authorities WHERE run_id = ?')
          .run(dispatch.run_id)
        store.commandV2(run.id, mutation)
        expect(pipelineCandidatePin(h.db, dispatch.id)).toBeUndefined()
      }
      expect(await submit()).toMatchObject({ receipt: { requestId: 'fixture-submit' } })
      expect(pipelineCandidatePin(h.db, dispatch.id)?.digest).toBe(
        store.getV2(run.id).candidates[0].digest
      )
      if (scenario === 'assignment changed') {
        h.db.db
          .prepare(
            'UPDATE dispatch_contexts SET consumer_generation = consumer_generation + 1 WHERE id = ?'
          )
          .run(dispatch.id)
        await expect(submit()).rejects.toThrow('pipeline_candidate_conflict')
        expect(await sendReport()).toMatchObject({ lifecycle: { action: 'completed' } })
        await advancePipelineV2(store, v2Ports, run.id)
        expect(store.getV2(run.id)).toMatchObject({ state: 'reconciliation_required' })
        return
      }
      expect(await sendReport()).toMatchObject({
        lifecycle: { action: 'completed', dispatchId: dispatch.id }
      })
      expect(await submit()).toMatchObject({ receipt: { requestId: 'fixture-submit' } })
      const report = h.db
        .getInbox(20, dispatch.run_id)
        .find((message) => message.type === 'worker_done')!
      expect(reconcileLifecycleMessage(h.db, report)).toMatchObject({ action: 'completed' })
      await advancePipelineV2(store, v2Ports, run.id)
      expect(store.getV2(run.id).waitReason).toBe('owner_gate')
      await expect(start('discussion')).rejects.toThrow('pipeline_session_executor_changed')
      expect(h.db.getActiveDispatchForIdentity('term_worker', h.workerPaneKey)).toBeUndefined()
      observedModel = 'fixture-model-a'
      disableDuringObservation = true
      await expect(start('discussion')).rejects.toThrow('pipeline_definition_disabled')
      expect(h.db.getActiveDispatchForIdentity('term_worker', h.workerPaneKey)).toBeUndefined()
      launchAllowed = true
      disableDuringObservation = false
      const discussion = await start('discussion')
      expect(discussion).toMatchObject({
        state: 'ready',
        session: { sessionId: first.session!.sessionId }
      })
      expect(store.getV2(run.id).state).toBe('waiting_owner')
      expect(h.db.getActiveDispatchForIdentity('term_worker', h.workerPaneKey)?.id).toBe(
        discussion.dispatchId
      )
    } finally {
      store.close()
    }
  }
)
