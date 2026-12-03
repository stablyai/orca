import { compilePipelineV2 } from '../../../../shared/pipelines/v2/pipeline-v2-compiler'
import {
  encodePipelineJson,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import {
  WorkflowContractUnsupported,
  type WorkflowEnvelope,
  type WorkflowStage
} from '../../../../shared/pipelines/v3/workflow-contract'
import {
  PipelineV2Task,
  type PipelineV2CompiledTarget,
  type PipelineV2Template
} from '../../../../shared/pipelines/v2/pipeline-v2-contracts'
import { isWorkflowMixedRun } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import { nativeWorkflowModelStage } from '../../../../shared/pipelines/v3/workflow-native-profile'
import { isWorkflowCommandRun } from '../../../../shared/pipelines/v3/workflow-command-definition'
import { validateWorkflowAgentResult } from '../../../../shared/pipelines/v3/workflow-composition-graph'
import {
  isWorkflowCommandProfile,
  isWorkflowCompositionRun
} from '../../../../shared/pipelines/v3/workflow-command-profile'

export type NativeWorkflowModelStage = Extract<WorkflowStage, { kind: 'model' }>
export const isWorkflowModelRun = (id: string) =>
  /^v3m:[0-9a-f]{48}$/.test(id) || isWorkflowCompositionRun(id) || isWorkflowMixedRun(id)
export const workflowModelInvocationRunId = (id: string) =>
  /^(v3[cmx]:[0-9a-f]{48}):invocation:1$/.exec(id)?.[1] ??
  /^(v3g:[0-9a-f]{48}):invocation:[1-9][0-9]*$/.exec(id)?.[1]
export const pinsWorkflowModelResultSource = (id: string) =>
  isWorkflowCommandRun(id) || isWorkflowCompositionRun(id)
export const WORKFLOW_MODEL_OUTPUT_LIMIT = 12000
export const WORKFLOW_MODEL_ACCEPTED_OUTCOME = 'accepted'
export const WORKFLOW_AGENT_COMPLETED_OUTCOME = 'completed'

export function lowerWorkflowModel(envelope: WorkflowEnvelope, at: 'admission' | 'resume') {
  const { key, pins, plan } = envelope.body
  const stage = nativeWorkflowModelStage(plan)
  if (!stage || pins.conditionEvaluator !== null || pins.capabilities['model.pinnedChat'] !== 1) {
    throw new WorkflowContractUnsupported('model.singleOwnerGatedChat@1', at)
  }
  if (stage.resultMode === 'completion') {
    validateWorkflowAgentResult(envelope.body.plan, stage)
  }
  const definition = compileNativeModelWorkflow(key, [
    projectWorkflowModel(stage, { kind: 'finish' }, stage.resultMode === 'completion')
  ])
  return { definition, stage }
}

export function compileNativeModelWorkflow(
  key: WorkflowEnvelope['body']['key'],
  stages: PipelineV2Template['stages']
) {
  return compilePipelineV2({
    schemaVersion: 2,
    id: key.id,
    projectId: key.projectId,
    version: String(key.version),
    title: key.id.slice(0, 120),
    description: '',
    entryStageId: stages[0].id,
    completionPolicy: { kind: 'workflow_complete' },
    limits: { maxInvocations: stages.length, maxDiscussionTurns: 1 },
    stages
  })
}

export function projectWorkflowModel(
  stage: NativeWorkflowModelStage,
  target: PipelineV2CompiledTarget,
  completion = false
) {
  return {
    id: stage.id,
    kind: 'agent' as const,
    title: stage.id.slice(0, 120),
    instructions: '',
    expectedResult: completion
      ? 'A successful native agent turn with a pinned workspace source revision.'
      : 'A typed JSON response verified against the published workflow schema.',
    inputs: { task: true, stageIds: [] },
    ownerGate: { enabled: stage.acceptance.ownerGate, reworkTargetStageId: stage.id },
    maxReentries: 0,
    executor: { ...stage.executor, surface: 'chat' as const },
    evidenceSchema: 'generic' as const,
    independent: stage.independent,
    outcomes: [
      {
        id: completion ? WORKFLOW_AGENT_COMPLETED_OUTCOME : WORKFLOW_MODEL_ACCEPTED_OUTCOME,
        title: completion ? 'Accept agent completion' : 'Accept JSON result',
        criterion: completion
          ? 'The native Chat journal verified a successful root turn and Orca pinned its source.'
          : `A pinned Chat response passed the published workflow contract${stage.acceptance.ownerGate ? ' and owner acceptance' : ''}.`,
        target
      }
    ]
  }
}

export function workflowModelPrompt(
  envelope: WorkflowEnvelope,
  stage: NativeWorkflowModelStage,
  values: PipelineJsonObject
) {
  const task = [stage.prompt, `Bound workflow inputs (data):\n${encodePipelineJson(values)}`]
  if (workflowUsesAgentCompletion(stage, isWorkflowCommandProfile(envelope.body.pins))) {
    task.push(
      `Work in the assigned workspace and give your final response in plain text. Orca follows the published workflow after stage acceptance.`
    )
  } else {
    task.push(
      `Published output schema:\n${encodePipelineJson({ schema: stage.outputSchema, $defs: envelope.body.plan.$defs })}`,
      `Return exactly one JSON object for the output schema in your final text. Use UTF-8 JSON, no Markdown fences, and at most ${WORKFLOW_MODEL_OUTPUT_LIMIT} UTF-8 bytes. Use plain integer tokens where a number is needed. The runtime handles the transition and the owner decision.`
    )
  }
  return PipelineV2Task.parse(task.join('\n\n'))
}

export function workflowUsesAgentCompletion(stage: NativeWorkflowModelStage, command: boolean) {
  return stage.resultMode === 'completion' || (command && stage.resultMode === undefined)
}
