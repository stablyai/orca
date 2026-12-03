import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { WorkflowEnvelope } from '../../../../shared/pipelines/v3/workflow-contract'
import {
  isWorkflowCompositionRun,
  workflowCommandEntries
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { OperationReceipt } from './pipeline-operation-contract'
import type { WorkflowOperationBinding } from './workflow-operation-admission'
import type { WorkflowOperationEnvironment } from './workflow-operation-runtime'
import {
  bindWorkflowOperationInput,
  verifyWorkflowOperationReceipt,
  workflowOperationIdentity
} from './workflow-operation-decision'
import { workspaceCommandTarget } from './workflow-command-process'
import { runWorkspaceCommand } from './workflow-command-execution'
import { readWorkflowCompositionEvidence } from './workflow-composition-evidence'

export async function evaluateWorkflowCommand(
  runtime: WorkflowOperationEnvironment,
  run: PipelineV2Run,
  binding: WorkflowOperationBinding,
  envelope: WorkflowEnvelope,
  invocation: PipelineV2Invocation,
  prior: OperationReceipt | undefined,
  current: () => Promise<boolean>
) {
  const { workspace } = run
  const entry = workflowCommandEntries(envelope.body, 'resume').find(
    ({ operation }) => operation.id === invocation.stageId
  )
  if (!entry) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  const { command, operation: stage } = entry
  const operation = envelope.body.pins.operations[stage.id]
  const targetPin = binding.entryTarget
  if (
    targetPin?.namespace !== 'workspace' ||
    binding.registryDigest !==
      (isWorkflowCompositionRun(run.id) ? envelope.digest : operation.digest)
  ) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  const predecessors = isWorkflowCompositionRun(run.id)
    ? (
        await readWorkflowCompositionEvidence(
          run,
          binding,
          envelope,
          runtime.operations,
          runtime.parallel
        )
      ).accepted
    : undefined
  const { bound } = prior
    ? verifyWorkflowOperationReceipt(run, binding, envelope, invocation, prior, predecessors)
    : bindWorkflowOperationInput(run, binding, envelope, invocation, predecessors)
  return runWorkspaceCommand(
    {
      workspace: workspace.path,
      definition: command.definition,
      invocation: workflowOperationIdentity(run, binding, invocation),
      request: { operation, intent: 'command', targetPin, inputs: bound.values },
      inputs: bound.values,
      journal: runtime.operations,
      plan: envelope.body.plan,
      stage,
      validateCurrent: async () => {
        if (
          (await runtime.sourceRevision(workspace)) !== invocation.sourceRevision ||
          digestPipelineJson(await workspaceCommandTarget(workspace)) !==
            digestPipelineJson(targetPin)
        ) {
          throw new Error('pipeline_source_changed')
        }
        if (!(await current())) {
          throw new Error('pipeline_invocation_stale')
        }
      }
    },
    prior
  )
}
