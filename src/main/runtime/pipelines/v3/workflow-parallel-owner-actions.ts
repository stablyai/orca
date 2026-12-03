import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { ParallelPreserveParams } from '../../../../shared/rpc-contract/pipeline-v3-parallel-params'
import { matchesParallelRunFence } from './pipeline-parallel-authority'
import { parallelView } from './pipeline-parallel-state'
import { loadWorkflowParallel, workflowParallelScope } from './workflow-parallel-admission'
import type { workflowParallelAgents } from './workflow-parallel-agents'
import type { WorkflowParallelEnvironment } from './workflow-parallel-runtime'

export function workflowParallelOwnerActions(
  env: WorkflowParallelEnvironment,
  agents: ReturnType<typeof workflowParallelAgents>
) {
  const { store, templates, journal } = env
  return async (request: ParallelPreserveParams) => {
    const { attempt, disposition, expectedRunRevision, expectedRevision } = request
    const run = await store.getV2(attempt.scope.runId)
    const loaded = await loadWorkflowParallel(templates, run)
    if (
      !loaded ||
      digestPipelineJson(workflowParallelScope(loaded.binding, run)) !==
        digestPipelineJson(attempt.scope)
    ) {
      throw new Error('pipeline_parallel_scope_changed')
    }
    if (run.revision !== expectedRunRevision) {
      throw new Error('pipeline_revision_conflict')
    }
    const state = await journal.read(attempt.scope)
    if (!state?.owner || state.owner.invocationId !== run.activeInvocationId) {
      throw new Error('pipeline_parallel_owner_changed')
    }
    await env.assertWorkspace(run.workspace)
    if (disposition.kind === 'preserve') {
      return parallelView(await journal.preserve(attempt, disposition, expectedRevision))
    }
    if (
      !loaded.models ||
      !['running', 'paused'].includes(run.state) ||
      state.revision !== expectedRevision
    ) {
      throw new Error('pipeline_parallel_revision_conflict')
    }
    const current = state.branches.find(({ key }) => key === attempt.key)?.attempt
    if (!current || digestPipelineJson(current.selector) !== digestPipelineJson(attempt)) {
      throw new Error('pipeline_parallel_attempt_changed')
    }
    if (disposition.kind === 'accept') {
      const fence = { ...state.owner, expectedRunRevision }
      if (
        !matchesParallelRunFence(run, attempt.scope, fence) ||
        (await env.sourceRevision(run.workspace)) !== fence.sourceRevision
      ) {
        throw new Error('pipeline_parallel_owner_changed')
      }
      const model = loaded.models.get(current.pin.stageId)
      const proof = model && (await agents.observe({ attempt: current, model, loaded, run, fence }))
      if (!proof || digestPipelineJson(proof) !== digestPipelineJson(current.result)) {
        throw new Error('pipeline_parallel_branch_proof_missing')
      }
      return parallelView(
        await journal.mutateAttempt(attempt, { ...disposition, expectedRevision }, fence)
      )
    }
    if (disposition.kind === 'retry') {
      if (state.plan.join.onFailure !== 'hold' && current.result.state !== 'blocked') {
        throw new Error('pipeline_parallel_retry_requires_held_join')
      }
      return parallelView(
        await journal.mutateAttempt(attempt, { ...disposition, expectedRevision })
      )
    }
    const model = loaded.models.get(current.pin.stageId)
    if (!model || current.result.state !== 'unknown') {
      throw new Error('pipeline_parallel_stop_unavailable')
    }
    const result = await agents.stop({
      attempt: current,
      model,
      loaded,
      run,
      fence: { ...state.owner, expectedRunRevision }
    })
    if (result?.state !== 'failed') {
      throw new Error('pipeline_parallel_stop_unconfirmed')
    }
    return parallelView(await journal.settle(attempt, result))
  }
}
