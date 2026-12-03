import {
  decodePipelineJson,
  digestPipelineJson,
  encodePipelineJson,
  pipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertDataValue } from '../../../../shared/pipelines/v3/data-schema'
import {
  bindWorkflowValues,
  type WorkflowAcceptedVisit
} from '../../../../shared/pipelines/v3/workflow-bindings'
import { PipelineDecisionRecord } from '../../../../shared/pipelines/v3/pipeline-decision-record'
import type { WorkflowEnvelope } from '../../../../shared/pipelines/v3/workflow-contract'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { currentPipelineV2Visit, followPipelineV2Target } from '../v2/pipeline-v2-routing'
import type { OperationReceipt } from './pipeline-operation-contract'
import { operationPipelineTransitionFact } from './pipeline-operation-routing'
import { decidePipelineTransition } from './pipeline-transition-decision'
import type { WorkflowOperationBinding } from './workflow-operation-admission'
import { mixedWorkflowPredecessors } from './workflow-mixed-evidence'
import { workflowOperationIdentity } from './workflow-operation-identity'
export { workflowEffectId, workflowOperationIdentity } from './workflow-operation-identity'
import { isWorkflowMixedRun } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import {
  isWorkflowCommandProfile,
  isWorkflowCompositionRun
} from '../../../../shared/pipelines/v3/workflow-command-profile'

// A hold based on pinned output is final for this invocation.
const routeHoldPrefix = 'pipeline_operation_route_'

export function hasRecordedWorkflowOperationRouteHold(run: PipelineV2Run): boolean {
  return run.state === 'reconciliation_required' && Boolean(run.reason?.startsWith(routeHoldPrefix))
}

export function bindWorkflowOperationInput(
  run: PipelineV2Run,
  binding: WorkflowOperationBinding,
  envelope: WorkflowEnvelope,
  invocation: PipelineV2Invocation,
  predecessors?: WorkflowAcceptedVisit[]
) {
  const stage = envelope.body.plan.stages.find(({ id }) => id === invocation.stageId)
  if (!stage || stage.kind !== 'operation') {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  const bound = bindWorkflowValues(
    envelope.body.plan,
    stage.inputs,
    stage.inputSchema,
    binding.runInput,
    predecessors ?? mixedWorkflowPredecessors(run, envelope)
  )
  return { stage, bound }
}

export function verifyWorkflowOperationReceipt(
  run: PipelineV2Run,
  binding: WorkflowOperationBinding,
  envelope: WorkflowEnvelope,
  invocation: PipelineV2Invocation,
  receipt: OperationReceipt,
  predecessors?: WorkflowAcceptedVisit[]
) {
  const { stage, bound } = bindWorkflowOperationInput(
    run,
    binding,
    envelope,
    invocation,
    predecessors
  )
  const { request, requestText, payloadDigest } = receipt.identity
  const command = isWorkflowCommandProfile(envelope.body.pins)
  if (
    encodePipelineJson(receipt.identity.invocation) !==
      encodePipelineJson(workflowOperationIdentity(run, binding, invocation)) ||
    encodePipelineJson(request.operation) !==
      encodePipelineJson(envelope.body.pins.operations[stage.id]) ||
    encodePipelineJson(request.inputs) !== encodePipelineJson(bound.values) ||
    encodePipelineJson(request) !== requestText ||
    digestPipelineJson(request) !== payloadDigest ||
    ((command || invocation.visitId === run.visits[0]?.id) &&
      encodePipelineJson(request.targetPin) !== encodePipelineJson(binding.entryTarget ?? null)) ||
    (command
      ? request.intent !== 'command' ||
        request.targetPin.hostId !== run.workspace.hostId ||
        request.targetPin.slot.workspaceId !== run.workspace.id ||
        request.targetPin.expected.kind !== 'existing' ||
        request.targetPin.expected.instanceId !== run.workspace.instanceId ||
        (receipt.execution &&
          (receipt.execution.runner !== 'operation.workspaceCommand@1' ||
            encodePipelineJson(receipt.execution.executor) !==
              encodePipelineJson(envelope.body.commands?.[stage.id]?.definition ?? null)))
      : request.intent === 'command') ||
    (!command &&
      isWorkflowMixedRun(run.id) &&
      (request.intent !== 'write' ||
        request.targetPin.namespace !== 'fixture.report' ||
        request.targetPin.hostId !== run.workspace.hostId ||
        request.targetPin.slot.workspaceInstanceId !== run.workspace.instanceId ||
        request.targetPin.slot.key !== bound.values.reportId ||
        request.targetPin.expected.kind !== 'absent'))
  ) {
    throw new Error('pipeline_operation_receipt_conflict')
  }
  return { stage, bound }
}

export function workflowAcceptedVisit(
  run: PipelineV2Run,
  binding: WorkflowOperationBinding,
  envelope: WorkflowEnvelope,
  invocation: PipelineV2Invocation,
  receipt: OperationReceipt,
  predecessors?: WorkflowAcceptedVisit[]
): WorkflowAcceptedVisit {
  const { stage } = verifyWorkflowOperationReceipt(
    run,
    binding,
    envelope,
    invocation,
    receipt,
    predecessors
  )
  const acceptance = receipt.acceptance
  const output = decodePipelineJson(encodePipelineJson(acceptance?.output ?? null))
  if (
    !acceptance ||
    !pipelineJsonObject(output) ||
    digestPipelineJson(output) !== acceptance.outputDigest
  ) {
    throw new Error('pipeline_operation_acceptance_missing')
  }
  assertDataValue(output, stage.outputSchema, envelope.body.plan.$defs)
  return {
    stageId: invocation.stageId,
    visitId: invocation.visitId,
    invocationId: invocation.id,
    candidateId: acceptance.candidateId,
    outputDigest: acceptance.outputDigest,
    output
  }
}

function completionExports(
  envelope: WorkflowEnvelope,
  binding: WorkflowOperationBinding,
  visits: readonly WorkflowAcceptedVisit[]
) {
  const plan = envelope.body.plan
  return bindWorkflowValues(plan, plan.outputs, plan.outputSchema, binding.runInput, visits)
}

const decisionBindings = (
  evidence: ReturnType<typeof bindWorkflowValues>['evidence']
): PipelineDecisionRecord['inputs']['bindings'] =>
  evidence.map(({ key, origin, visitId, invocationId, candidateId, outputDigest }) => {
    if (origin !== 'source' && origin !== 'default' && origin !== 'missing') {
      throw new Error('pipeline_operation_binding_origin_invalid')
    }
    return {
      key,
      origin,
      sourceVisit:
        visitId && invocationId && candidateId && outputDigest
          ? { visitId, invocationId, candidateId, outputDigest }
          : null
    }
  })

export function decideWorkflowOperation(
  run: PipelineV2Run,
  binding: WorkflowOperationBinding,
  envelope: WorkflowEnvelope,
  invocation: PipelineV2Invocation,
  receipt: OperationReceipt,
  predecessors: WorkflowAcceptedVisit[]
) {
  const inputVisits = isWorkflowCompositionRun(run.id) ? predecessors : undefined
  const { stage, bound } = verifyWorkflowOperationReceipt(
    run,
    binding,
    envelope,
    invocation,
    receipt,
    inputVisits
  )
  const { plan, pins } = envelope.body
  const subject = {
    hostId: run.workspace.hostId,
    workspaceInstanceId: run.workspace.instanceId,
    runId: run.id,
    runRevision: run.revision,
    definitionDigest: binding.digest,
    visitId: invocation.visitId,
    invocationId: invocation.id,
    stageId: stage.id
  }
  const fact = operationPipelineTransitionFact(subject, receipt, digestPipelineJson)
  return PipelineDecisionRecord.parse(
    decidePipelineTransition(
      {
        subject,
        pins,
        plan,
        visits: run.visits,
        fact,
        inputs: {
          runInputDigest: digestPipelineJson(binding.runInput),
          boundInputDigest: digestPipelineJson(bound.values),
          bindings: decisionBindings(bound.evidence)
        }
      },
      {
        digest: digestPipelineJson,
        validateOutput: (schema, value) =>
          assertDataValue(decodePipelineJson(encodePipelineJson(value)), schema, plan.$defs)
      },
      () => {
        try {
          const current = workflowAcceptedVisit(
            run,
            binding,
            envelope,
            invocation,
            receipt,
            inputVisits
          )
          const exports = completionExports(envelope, binding, [current, ...predecessors])
          return {
            state: 'approved',
            exportsDigest: digestPipelineJson(exports.values),
            bindings: decisionBindings(exports.evidence)
          }
        } catch {
          return { state: 'hold', reason: 'pipeline_operation_invalid_exports', bindings: [] }
        }
      }
    )
  )
}

export function workflowOperationOutputs(
  envelope: WorkflowEnvelope,
  binding: WorkflowOperationBinding,
  visits: readonly WorkflowAcceptedVisit[]
) {
  return completionExports(envelope, binding, visits).values
}

export function applyWorkflowOperationDecision(
  run: PipelineV2Run,
  record: PipelineDecisionRecord,
  reason?: string
) {
  const { subject, decision, fact } = record
  const invocation = run.invocations.find(({ id }) => id === run.activeInvocationId)
  const visit = currentPipelineV2Visit(run)
  if (
    !invocation ||
    run.id !== subject.runId ||
    run.activeInvocationId !== subject.invocationId ||
    run.workspace.instanceId !== subject.workspaceInstanceId ||
    run.revision !== subject.runRevision ||
    visit.id !== subject.visitId ||
    run.stageId !== subject.stageId ||
    !['running', 'reconciliation_required'].includes(run.state)
  ) {
    throw new Error('pipeline_invocation_conflict')
  }
  if (decision.kind === 'hold') {
    run.state = 'reconciliation_required'
    invocation.state = 'uncertain'
    const pinnedOutput = fact.state === 'accepted' || (fact.state === 'hold' && fact.rejectedOutput)
    run.reason =
      (record.conditionEvaluator || isWorkflowMixedRun(run.id)) && pinnedOutput
        ? `${routeHoldPrefix}${decision.reason}`
        : (reason ?? decision.reason)
    return
  }
  invocation.state = 'settled'
  visit.state = 'completed'
  delete run.activeInvocationId
  delete run.reason
  if (decision.kind === 'terminal') {
    run.state = decision.end
  } else {
    followPipelineV2Target(run, { kind: 'stage', stageId: decision.stageId })
  }
}
