import {
  digestPipelineJson,
  encodePipelineJson,
  pipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertDataValue } from '../../../../shared/pipelines/v3/data-schema'
import type {
  ParallelBranchResult,
  ParallelWorkspaceBinding
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { WorkflowEnvelope } from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkspaceCommandTarget } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import type { WorkflowParallelBinding } from './workflow-parallel-admission'
import type { ParallelJournalPort } from './pipeline-parallel-store-port'
import type { PipelineResourceWorkspace } from './pipeline-local-targets'
import type { PipelineResourceService } from './pipeline-resource-service'
import type { OperationJournalPort, OperationReceipt } from './pipeline-operation-contract'
import type { ParallelAttempt, ParallelRunFence } from './pipeline-parallel-state'
import type { workflowParallelCommandEntries } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { pipelineCommit, pipelineSourceRevision } from '../pipeline-evidence'
import { commandBindingMatches, parallelCommandOwner } from './pipeline-parallel-authority'
import { blockedParallelBranch } from './pipeline-parallel-stage'
import { runWorkspaceCommand } from './workflow-command-execution'

type Job = {
  attempt: ParallelAttempt
  entry: ReturnType<typeof workflowParallelCommandEntries>['entries'][number]
  run: PipelineV2Run
  fence: ParallelRunFence
  binding: WorkflowParallelBinding
  envelope: WorkflowEnvelope
}

function executionPins({ attempt, entry, run, fence, binding, envelope }: Job) {
  const { command, workspace, pin } = attempt
  if (
    !command ||
    !workspace ||
    !commandBindingMatches(attempt, command) ||
    attempt.ownerInvocationId !== fence.invocationId ||
    pin.stageDigest !== digestPipelineJson(entry.operation) ||
    pin.dependencyDigests.source !== fence.sourceRevision ||
    pin.dependencyDigests.command !== envelope.body.pins.operations[entry.operation.id].digest ||
    command.claim.target.namespace !== 'workspace'
  ) {
    throw new Error('pipeline_parallel_command_binding_conflict')
  }
  const { effectId, invocationId, attemptId, visitId } = parallelCommandOwner(attempt)
  const invocation = {
    hostId: workspace.hostId,
    workspaceInstanceId: workspace.instanceId,
    projectId: run.workspace.projectId,
    runId: run.id,
    visitId,
    invocationId,
    effectId,
    attemptId,
    requestId: `${effectId}:request`,
    idempotencyKey: effectId,
    definitionDigest: binding.digest,
    sourceDigest: digestPipelineJson(command.sourceRevision),
    buildDigest: pin.digest,
    runRevision: fence.inputRevision + 1
  }
  const request = {
    operation: envelope.body.pins.operations[entry.operation.id],
    intent: 'command' as const,
    targetPin: command.claim.target satisfies WorkspaceCommandTarget,
    inputs: pin.input
  }
  return { invocation, request, command }
}

export function matchesParallelCommandReceipt(job: Job, receipt: OperationReceipt) {
  const { invocation, request } = executionPins(job)
  return (
    encodePipelineJson(receipt.identity.invocation) === encodePipelineJson(invocation) &&
    encodePipelineJson(receipt.identity.request) === encodePipelineJson(request) &&
    receipt.identity.requestText === encodePipelineJson(request) &&
    receipt.identity.payloadDigest === digestPipelineJson(request) &&
    (!receipt.execution ||
      (receipt.execution.runner === 'operation.workspaceCommand@1' &&
        encodePipelineJson(receipt.execution.executor) ===
          encodePipelineJson(job.entry.command.definition)))
  )
}

export function workflowParallelCommands({
  operations,
  journal,
  resources,
  lookupWorkspace
}: {
  operations: OperationJournalPort
  journal: ParallelJournalPort
  resources: PipelineResourceService
  lookupWorkspace(id: string): Promise<PipelineResourceWorkspace | undefined>
}) {
  async function currentWorkspace(binding: ParallelWorkspaceBinding) {
    const workspace = await lookupWorkspace(binding.id)
    return workspace &&
      workspace.kind === 'git' &&
      workspace.hostId === 'local' &&
      workspace.instanceId === binding.instanceId &&
      workspace.projectId === binding.projectId
      ? { ...workspace, hostId: 'local' as const }
      : undefined
  }

  async function observe(
    job: Job,
    authorize?: () => Promise<boolean>
  ): Promise<ParallelBranchResult | undefined> {
    const { attempt, entry, run, envelope } = job
    if (!attempt.command || !attempt.workspace) {
      return undefined
    }
    const { invocation, request, command } = executionPins(job)
    const prior = await operations.read(invocation.effectId)
    if (!authorize && prior?.phase !== 'settled') {
      return undefined
    }
    if (prior && !matchesParallelCommandReceipt(job, prior)) {
      throw new Error('pipeline_parallel_branch_proof_missing')
    }
    const target = await currentWorkspace(attempt.workspace)
    if (!target) {
      return undefined
    }
    const claims = resources.forRun(run.id, target, 'observe')
    const assertCurrent = async () => {
      if ((await pipelineSourceRevision(target)) !== command.sourceRevision) {
        throw new Error('pipeline_source_changed')
      }
      if (
        authorize &&
        (!(await authorize()) || (await claims.verify(command.claim)).code !== 'verified')
      ) {
        throw new Error('pipeline_invocation_stale')
      }
    }
    const receipt = await runWorkspaceCommand(
      {
        workspace: target.path,
        definition: entry.command.definition,
        invocation,
        request,
        inputs: attempt.pin.input,
        journal: operations,
        plan: envelope.body.plan,
        stage: entry.operation,
        validateCurrent: assertCurrent
      },
      prior
    )
    if (receipt.phase !== 'settled' || !matchesParallelCommandReceipt(job, receipt)) {
      return undefined
    }

    const complete = receipt.disposition === 'accepted' && receipt.acceptance
    const failed =
      receipt.disposition === 'execution_failed' &&
      receipt.execution?.state === 'execution_failed' &&
      receipt.effect.observation?.postconditions.processExited === true
    const blocked = receipt.effect.state === 'not_applied'
    if (!complete && !failed && !blocked) {
      return undefined
    }
    const current = await resources.preview(
      target,
      { namespace: 'workspace', selector: 'runWorkspace' },
      'observe'
    )
    if (
      current.code !== 'resolved' ||
      digestPipelineJson(current.target) !== digestPipelineJson(request.targetPin) ||
      (await pipelineSourceRevision(target)) !== command.sourceRevision
    ) {
      return undefined
    }
    // The resource claim covers the workspace incarnation. Command effects have their own receipts.
    const released = await claims.release(command.claim, {
      state: 'not_applied',
      receiptId: receipt.effect.receiptId
    })
    if (released.code !== 'released') {
      return undefined
    }
    const evidence = [{ receiptId: receipt.effect.receiptId, digest: digestPipelineJson(receipt) }]
    const usage = { commands: receipt.execution ? 1 : 0 }
    if (complete && pipelineJsonObject(complete.output)) {
      assertDataValue(complete.output, entry.operation.outputSchema, envelope.body.plan.$defs)
      return { state: 'complete', output: complete.output, evidence, usage }
    }
    return failed
      ? { state: 'failed', evidence, usage }
      : { ...blockedParallelBranch('execution_blocked'), evidence, usage }
  }

  return {
    recover: (job: Job) => observe(job),
    run: async (
      job: Job,
      workspace: ParallelWorkspaceBinding,
      authorize: () => Promise<boolean>
    ): Promise<ParallelBranchResult> => {
      const { attempt, run, fence } = job
      const unknown = { state: 'unknown' as const, evidence: [], usage: null }
      const target = await currentWorkspace(workspace)
      if (
        !target ||
        (workspace.ownership === 'owned' &&
          (await pipelineCommit(target.path)) !== workspace.sourceCommit)
      ) {
        return blockedParallelBranch('target_changed')
      }
      const sourceRevision = await pipelineSourceRevision(target)
      if (workspace.ownership === 'borrowed' && sourceRevision !== fence.sourceRevision) {
        return blockedParallelBranch('target_changed')
      }
      const scope = await resources.preview(
        target,
        { namespace: 'workspace', selector: 'runWorkspace' },
        'observe'
      )
      if (scope.code !== 'resolved') {
        return blockedParallelBranch(
          scope.code === 'target_changed' ? 'target_changed' : 'unsupported'
        )
      }
      if (!(await authorize())) {
        return blockedParallelBranch('authority_unavailable')
      }
      const claims = resources.forRun(run.id, target, 'observe')
      const acquired = await claims.acquire(parallelCommandOwner(attempt), scope.target)
      if (acquired.code !== 'acquired') {
        return acquired.code === 'effect_unknown'
          ? unknown
          : blockedParallelBranch(
              acquired.code === 'resource_conflict' ? 'resource_conflict' : 'target_changed'
            )
      }
      const command = { claim: acquired.claim, sourceRevision }
      await journal.bindCommand(attempt.selector, command, fence)
      return (await observe({ ...job, attempt: { ...attempt, command } }, authorize)) ?? unknown
    }
  }
}
