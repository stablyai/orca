import type { OperationScope } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import { workflowEffectId } from './workflow-operation-identity'
import { scopedOperationReceipt } from './workflow-operation-reconcile-history'
import { loadWorkflowParallel, workflowParallelScope } from './workflow-parallel-admission'
import { matchesParallelCommandReceipt } from './workflow-parallel-commands'
import { parallelView } from './pipeline-parallel-state'
import { workflowParallelOutput } from './workflow-parallel-join'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { isWorkflowParallelRun } from './workflow-native-run-binding'
import type { ParallelState } from './pipeline-parallel-state'
import type { WorkflowParallelEnvironment } from './workflow-parallel-runtime'

type QueryEnvironment = Pick<
  WorkflowParallelEnvironment,
  'store' | 'templates' | 'journal' | 'assertWorkspace'
>

export async function readParallelCommandReceipt(env: QueryEnvironment, scope: OperationScope) {
  const { store } = env
  const run = await store.getV2(scope.runId)
  if (
    run.workspace.projectId !== scope.projectId ||
    run.workspace.hostId !== scope.hostId ||
    workflowEffectId(scope.invocationId) !== scope.effectId
  ) {
    throw new Error('pipeline_not_found')
  }
  const groups = await readParallelVisits(env, run)
  const match = groups.find(({ state }) =>
    state.branches.some(({ attempt }) => attempt?.selector.invocationId === scope.invocationId)
  )
  const attempt = match?.state.branches.find(
    ({ attempt }) => attempt?.selector.invocationId === scope.invocationId
  )?.attempt
  const loaded = match?.loaded
  const entry = attempt && loaded?.plan.commands.get(attempt.pin.stageId)
  const owner = match?.state.owner
  if (!loaded || !owner || !attempt || !entry) {
    throw new Error('pipeline_not_found')
  }
  await env.assertWorkspace(run.workspace)
  const receipt = scopedOperationReceipt(scope, await store.operationsV3.read(scope.effectId))
  return receipt &&
    matchesParallelCommandReceipt(
      {
        attempt,
        entry,
        run,
        fence: { ...owner, expectedRunRevision: run.revision },
        binding: loaded.binding,
        envelope: loaded.envelope
      },
      receipt
    )
    ? receipt
    : undefined
}

export async function readParallelRunStatus(
  env: QueryEnvironment,
  projectId: string,
  runId: string
) {
  const { store, templates, journal } = env
  const run = await store.getV2(runId)
  if (run.workspace.projectId !== projectId) {
    throw new Error('pipeline_not_found')
  }
  const loaded = isWorkflowParallelRun(run.id) && (await loadWorkflowParallel(templates, run))
  if (!loaded) {
    return undefined
  }
  await env.assertWorkspace(run.workspace)
  const state = await journal.read(workflowParallelScope(loaded.binding, run))
  const result: { outputs?: ReturnType<typeof workflowParallelOutput> } = {}
  if (run.state === 'completed') {
    const candidate = run.candidates.find(
      ({ id }) => id === run.visits.find(({ id }) => id === run.currentVisitId)?.acceptedCandidateId
    )
    const invocation = run.invocations.find(({ id }) => id === candidate?.invocationId)
    if (!state || !candidate || !invocation || state.owner?.invocationId !== invocation.id) {
      throw new Error('pipeline_parallel_branch_proof_missing')
    }
    result.outputs = workflowParallelOutput(loaded, state, invocation, candidate.id)
  }
  return {
    runId,
    state: run.state,
    revision: run.revision,
    key: loaded.binding.key,
    digest: loaded.binding.digest,
    ...(state ? { parallel: parallelView(state) } : {}),
    operations: state ? parallelOperationSummaries(state) : [],
    ...result
  }
}

export function parallelOperationSummaries(state: ParallelState) {
  return state.branches.flatMap(({ key, stageId, attempt }) => {
    if (!attempt?.workspace || !attempt.command) {
      return []
    }
    const { invocationId } = attempt.selector
    return [
      {
        stageId,
        branchKey: key,
        invocationId,
        effectId: workflowEffectId(invocationId),
        workspaceInstanceId: attempt.workspace.instanceId
      }
    ]
  })
}

export async function readParallelVisits(
  env: {
    templates: QueryEnvironment['templates']
    journal: Pick<QueryEnvironment['journal'], 'read'>
  },
  run: PipelineV2Run
) {
  const visits = await Promise.all(
    run.visits.map(async (visit) => {
      const loaded = await loadWorkflowParallel(env.templates, run, visit)
      if (!loaded) {
        return undefined
      }
      const state = await env.journal.read(workflowParallelScope(loaded.binding, run, visit))
      return state && { loaded, state }
    })
  )
  return visits.filter((visit) => visit !== undefined)
}
