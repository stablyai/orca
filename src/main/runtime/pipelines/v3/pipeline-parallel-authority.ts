import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type {
  ParallelScope,
  ParallelWorkspaceBinding
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import { isWorkflowCompositionRun } from '../../../../shared/pipelines/v3/workflow-native-profile-pins'
import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { workflowEffectId } from './workflow-operation-identity'
import type { ParallelAttempt, ParallelRunFence } from './pipeline-parallel-state'

export const PARALLEL_SESSION_ID = 'workflow-parallel'

export function isProjectedParallelStage(run: PipelineV2Run) {
  return (
    isWorkflowCompositionRun(run.id) &&
    run.definition.stages.some(
      (stage) =>
        stage.id === run.stageId &&
        stage.kind === 'checks' &&
        stage.executor.checkIds.length === 1 &&
        stage.executor.checkIds[0] === PARALLEL_SESSION_ID
    )
  )
}

export function matchesParallelRunFence(
  run: PipelineV2Run,
  scope: ParallelScope,
  fence: ParallelRunFence
): boolean {
  const active = run.invocations.find(({ id }) => id === run.activeInvocationId)
  return (
    run.id === scope.runId &&
    run.revision === fence.expectedRunRevision &&
    run.currentVisitId === scope.visitId &&
    run.stageId === scope.stageId &&
    run.workspace.id === scope.workspaceId &&
    run.workspace.instanceId === scope.workspaceInstanceId &&
    run.workspace.hostId === scope.hostId &&
    run.definitionEnabled &&
    run.state === 'running' &&
    run.sourceRevision === fence.sourceRevision &&
    active?.id === fence.invocationId &&
    active.inputRevision === fence.inputRevision &&
    active.sourceRevision === fence.sourceRevision &&
    active.visitId === scope.visitId &&
    active.stageId === scope.stageId &&
    active.purpose === 'stage' &&
    active.state === 'running' &&
    active.session?.kind === 'checks' &&
    active.session.sessionId === PARALLEL_SESSION_ID &&
    active.session.compatibilityKey === run.definitionDigest
  )
}

export function assertParallelWorkspace(
  attempt: ParallelAttempt,
  workspace: ParallelWorkspaceBinding
): void {
  const { scope } = attempt.selector
  const placementMatches =
    workspace.ownership === 'borrowed'
      ? attempt.pin.workspace.kind === 'current' &&
        workspace.id === scope.workspaceId &&
        workspace.instanceId === scope.workspaceInstanceId
      : attempt.pin.workspace.kind === 'isolated' &&
        workspace.id !== scope.workspaceId &&
        workspace.instanceId !== scope.workspaceInstanceId &&
        workspace.creationId === attempt.selector.attemptId &&
        workspace.sourceCommit === attempt.pin.sourceCommit
  if (
    workspace.hostId !== scope.hostId ||
    workspace.projectId !== scope.projectId ||
    !placementMatches
  ) {
    throw new Error('pipeline_parallel_workspace_mismatch')
  }
}

export function parallelCommandOwner({ selector }: ParallelAttempt) {
  const { scope, invocationId, attemptId } = selector
  return {
    runId: scope.runId,
    visitId: scope.visitId,
    invocationId,
    attemptId,
    effectId: workflowEffectId(invocationId)
  }
}

export function commandBindingMatches(
  attempt: ParallelAttempt,
  binding: NonNullable<ParallelAttempt['command']>
): boolean {
  return (
    attempt.workspace !== null &&
    binding.claim.target.namespace === 'workspace' &&
    binding.claim.target.hostId === attempt.workspace.hostId &&
    binding.claim.target.slot.workspaceId === attempt.workspace.id &&
    binding.claim.target.expected.kind === 'existing' &&
    binding.claim.target.expected.instanceId === attempt.workspace.instanceId &&
    digestPipelineJson(binding.claim.owner) === digestPipelineJson(parallelCommandOwner(attempt))
  )
}

export function assertParallelJournalOwner(
  readNativeRun: ((id: string) => PipelineV2Run) | undefined,
  scope: ParallelScope,
  fence?: ParallelRunFence
) {
  if (!fence && !readNativeRun) {
    return undefined
  }
  if (
    !fence ||
    !readNativeRun ||
    !matchesParallelRunFence(readNativeRun(scope.runId), scope, fence)
  ) {
    throw new Error('pipeline_parallel_owner_changed')
  }
  const { invocationId, inputRevision, sourceRevision } = fence
  return { invocationId, inputRevision, sourceRevision }
}
