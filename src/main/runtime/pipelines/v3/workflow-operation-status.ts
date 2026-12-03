import { parallelOperationSummaries, readParallelVisits } from './workflow-parallel-status'
import { parallelView } from './pipeline-parallel-state'
import {
  isWorkflowCompositionRun,
  isWorkflowGroupedProfile
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { readWorkflowCompositionEvidence } from './workflow-composition-evidence'
import { validateWorkflowOperationBinding } from './workflow-operation-admission'
import {
  workflowAcceptedVisit,
  workflowEffectId,
  workflowOperationOutputs
} from './workflow-operation-decision'
import type { WorkflowOperationEnvironment } from './workflow-operation-runtime'
import { mixedWorkflowPredecessors } from './workflow-mixed-evidence'

export async function statusWorkflowOperation(
  runtime: WorkflowOperationEnvironment,
  projectId: string,
  runId: string
) {
  const run = await runtime.store.getV2(runId)
  if (run.workspace.projectId !== projectId) {
    throw new Error('pipeline_not_found')
  }
  await runtime.assertWorkspace(run.workspace)
  const { binding, envelope } = await validateWorkflowOperationBinding(runtime.templates, run)
  const operationIds = new Set(
    envelope.body.plan.stages.filter(({ kind }) => kind === 'operation').map(({ id }) => id)
  )
  const receipts = await Promise.all(
    run.invocations
      .filter(({ stageId }) => operationIds.has(stageId))
      .map(async (invocation) => ({
        invocation,
        receipt: await runtime.operations.read(workflowEffectId(invocation.id))
      }))
  )
  const composition = isWorkflowCompositionRun(run.id)
  const completed = run.state === 'completed'
  const evidence =
    composition && (completed || run.visits.length > 1)
      ? await readWorkflowCompositionEvidence(
          run,
          binding,
          envelope,
          runtime.operations,
          runtime.parallel,
          completed
        )
      : undefined
  const visits =
    completed && !composition
      ? receipts
          .map(({ invocation, receipt }) => {
            if (!receipt) {
              throw new Error('pipeline_operation_acceptance_missing')
            }
            return workflowAcceptedVisit(run, binding, envelope, invocation, receipt)
          })
          .toReversed()
      : undefined
  const groups =
    runtime.parallel && isWorkflowGroupedProfile(envelope.body.pins)
      ? await readParallelVisits({ templates: runtime.templates, journal: runtime.parallel }, run)
      : []
  const lastGroup = groups.at(-1)
  return {
    runId,
    state: run.state,
    revision: run.revision,
    key: binding.key,
    digest: binding.digest,
    ...(run.reason && { reason: run.reason }),
    ...(lastGroup && { parallel: parallelView(lastGroup.state) }),
    operations: [
      ...groups.flatMap(({ state }) => parallelOperationSummaries(state)),
      ...receipts.flatMap(({ invocation, receipt }) =>
        receipt
          ? [
              {
                stageId: invocation.stageId,
                invocationId: invocation.id,
                effectId: receipt.identity.invocation.effectId,
                disposition: receipt.disposition,
                effect: receipt.effect.state,
                acceptanceReceiptId: receipt.acceptance?.receiptId ?? null
              }
            ]
          : []
      )
    ],
    ...(evidence && { agents: evidence.agents }),
    ...(evidence?.joins.length && { joins: evidence.joins }),
    ...(evidence &&
      completed && {
        outputs: workflowOperationOutputs(envelope, binding, evidence.accepted)
      }),
    ...(visits && {
      outputs: workflowOperationOutputs(envelope, binding, [
        ...visits,
        ...mixedWorkflowPredecessors(run, envelope)
      ])
    })
  }
}
