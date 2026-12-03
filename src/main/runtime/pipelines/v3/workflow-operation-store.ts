import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import * as z from 'zod'
import {
  OperationId,
  OperationRevision
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { PipelineOperationReconcileParams } from '../../../../shared/rpc-contract/pipeline-v3-operation-params'
import type { PipelineOperationJournal } from './pipeline-operation-journal'
import type { PipelineDecisionJournal } from './pipeline-decision-journal'
import type { WorkflowTemplates } from './workflow-templates'
import type { PipelineResourceComponent } from './pipeline-resource-component'
import { workflowOperationHost } from './workflow-operation-host'
import {
  applyWorkflowOperationDecision,
  decideWorkflowOperation,
  workflowAcceptedVisit,
  workflowEffectId,
  verifyWorkflowOperationReceipt
} from './workflow-operation-decision'
import {
  assertWorkflowOperationBinding,
  readWorkflowOperationBinding
} from './workflow-operation-admission'
import { isWorkflowCompositionRun } from '../../../../shared/pipelines/v3/workflow-command-profile'
import type { ParallelState } from './pipeline-parallel-state'
import { workflowCompositionEvidence } from './workflow-composition-evidence'
import { mixedWorkflowPredecessors } from './workflow-mixed-evidence'

export const WorkflowOperationSettlement = lazyZodSchema(() =>
  z.strictObject({
    runId: OperationId,
    expectedRunRevision: z.number().int().nonnegative(),
    workspaceInstanceId: OperationId,
    invocationId: OperationId,
    effectRevision: OperationRevision,
    requestId: OperationId,
    reconcile: PipelineOperationReconcileParams.optional()
  })
)
export type WorkflowOperationSettlement = z.infer<typeof WorkflowOperationSettlement>

export type WorkflowOperationReportWrite = {
  runId: string
  expectedRunRevision: number
  claim: Parameters<PipelineResourceComponent['reports']['write']>[0]
  input: Parameters<PipelineResourceComponent['reports']['write']>[1]
}

export function writeWorkflowOperationReportInJournal(
  request: WorkflowOperationReportWrite,
  stores: {
    run: (id: string) => PipelineV2Run
    resources: PipelineResourceComponent
    operations: Pick<PipelineOperationJournal, 'read'>
    templates: Pick<WorkflowTemplates, 'engineRun' | 'resolve'>
  },
  rawHostConfig: string | undefined
) {
  return stores.resources.journal.write(() => {
    const { claim, input } = request
    const run = stores.run(request.runId)
    const invocation = run.invocations.find(({ id }) => id === run.activeInvocationId)
    if (
      !invocation ||
      run.state !== 'running' ||
      !run.definitionEnabled ||
      run.revision !== request.expectedRunRevision ||
      invocation.id !== claim.owner.invocationId
    ) {
      throw new Error('pipeline_invocation_conflict')
    }
    const binding = readWorkflowOperationBinding(stores.templates.engineRun(run.id)?.data, run)
    const envelope = stores.templates.resolve(binding)
    assertWorkflowOperationBinding(run, binding, envelope)
    const receipt = stores.operations.read(workflowEffectId(invocation.id))
    if (
      !receipt ||
      receipt.identity.request.intent !== 'write' ||
      receipt.phase !== 'applying' ||
      receipt.claim?.fence !== claim.fence ||
      receipt.effect.state !== 'unknown' ||
      receipt.identity.payloadDigest !== input.requestDigest ||
      receipt.identity.invocation.idempotencyKey !== input.key ||
      receipt.identity.request.inputs.text !== input.text
    ) {
      throw new Error('pipeline_operation_receipt_conflict')
    }
    verifyWorkflowOperationReceipt(run, binding, envelope, invocation, receipt)
    const host = workflowOperationHost(rawHostConfig)
    const operation = host.resolve(
      run.workspace.projectId,
      receipt.identity.request.operation,
      'resume'
    )
    if (
      host.snapshot.digest !== binding.registryDigest ||
      operation.manifest.body.intent.kind !== 'write'
    ) {
      throw new Error('pipeline_operation_grant_denied')
    }
    return stores.resources.reports.write(claim, input)
  })
}

export function settleWorkflowOperationInJournal(
  run: PipelineV2Run,
  input: WorkflowOperationSettlement,
  stores: {
    templates: Pick<WorkflowTemplates, 'engineRun' | 'resolve'>
    operations: Pick<PipelineOperationJournal, 'read' | 'recordReconcileReply'>
    decisions: Pick<PipelineDecisionJournal, 'record'>
    parallel?: (runId: string, visitId: string) => ParallelState | undefined
  }
): PipelineV2Run {
  const { reconcile, ...request } = WorkflowOperationSettlement.parse(input)
  if (
    run.id !== request.runId ||
    run.revision !== request.expectedRunRevision ||
    run.workspace.instanceId !== request.workspaceInstanceId ||
    !run.definitionEnabled ||
    run.activeInvocationId !== request.invocationId ||
    !['running', 'reconciliation_required'].includes(run.state)
  ) {
    throw new Error('pipeline_revision_conflict')
  }
  const binding = readWorkflowOperationBinding(stores.templates.engineRun(run.id)?.data, run)
  const envelope = stores.templates.resolve(binding)
  assertWorkflowOperationBinding(run, binding, envelope)
  const invocation = run.invocations.find(({ id }) => id === request.invocationId)
  const receipt = stores.operations.read(workflowEffectId(request.invocationId))
  if (!invocation || receipt?.revision !== request.effectRevision) {
    throw new Error('pipeline_operation_receipt_conflict')
  }
  const predecessors = isWorkflowCompositionRun(run.id)
    ? workflowCompositionEvidence(
        run,
        binding,
        envelope,
        (id) => stores.operations.read(id),
        false,
        (id) => stores.parallel?.(run.id, id)
      ).accepted
    : operationPredecessors(run, binding, envelope, stores.operations)
  const decision = decideWorkflowOperation(
    run,
    binding,
    envelope,
    invocation,
    receipt,
    predecessors
  )
  stores.decisions.record(decision)
  const next = structuredClone(run)
  applyWorkflowOperationDecision(next, decision, receipt.reason ?? undefined)
  next.revision++
  next.eventSequence++
  if (reconcile) {
    stores.operations.recordReconcileReply(reconcile, request)
  }
  return PipelineV2Run.parse(next)
}

function operationPredecessors(
  run: PipelineV2Run,
  binding: ReturnType<typeof readWorkflowOperationBinding>,
  envelope: ReturnType<WorkflowTemplates['resolve']>,
  operations: Pick<PipelineOperationJournal, 'read'>
) {
  const operationIds = new Set(
    envelope.body.plan.stages.filter(({ kind }) => kind === 'operation').map(({ id }) => id)
  )
  const predecessors = run.invocations
    .filter(({ state, stageId }) => state === 'settled' && operationIds.has(stageId))
    .toReversed()
    .map((prior) => {
      const proof = operations.read(workflowEffectId(prior.id))
      if (!proof) {
        throw new Error('pipeline_operation_acceptance_missing')
      }
      return workflowAcceptedVisit(run, binding, envelope, prior, proof)
    })
  return [...predecessors, ...mixedWorkflowPredecessors(run, envelope)]
}
