import type {
  PipelineV2EffectiveExecutor,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { PipelineV2Admission } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import {
  assertWorkflowInput,
  bindWorkflowValues
} from '../../../../shared/pipelines/v3/workflow-bindings'
import { WorkflowContractUnsupported } from '../../../../shared/pipelines/v3/workflow-contract'
import {
  isWorkflowMixedProfile,
  isWorkflowMixedRun
} from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import { resolvePipelineV2Launch, type PipelineV2LaunchEnvironment } from '../v2/pipeline-v2-launch'
import { pipelineCommit } from '../pipeline-evidence'
import {
  isWorkflowModelRun,
  lowerWorkflowModel,
  workflowModelPrompt,
  type NativeWorkflowModelStage
} from './workflow-model-plan'
import {
  prepareWorkflowEngineBinding,
  prepareWorkflowStart,
  readPinnedWorkflowRun,
  type WorkflowEngineEnvironment,
  type WorkflowRunWorkspace,
  type WorkflowStartInput
} from './workflow-native-run-binding'
import type { WorkflowTemplatePort } from './workflow-template-port'
import { lowerWorkflowComposition } from './workflow-composition-plan'
import { lowerWorkflowMixed } from './workflow-mixed-plan'
import { prepareMixedWorkflowEffects } from './workflow-mixed-admission'
import { isWorkflowCommandRun } from '../../../../shared/pipelines/v3/workflow-command-definition'
import {
  isWorkflowCommandProfile,
  isWorkflowCompositionRun,
  workflowCommandStages
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { previewWorkspaceCommand, workspaceCommandTarget } from './workflow-command-process'

export async function resolveWorkflowModelExecutor(
  launch: PipelineV2LaunchEnvironment,
  stage: NativeWorkflowModelStage,
  workspace: { id: string; path: string },
  pinned?: PipelineV2EffectiveExecutor
) {
  const effective = await resolvePipelineV2Launch(
    launch,
    {
      executor: {
        ...stage.executor,
        surface: 'chat',
        ...(pinned
          ? {
              model: { kind: 'explicit', id: pinned.model },
              ...(pinned.effort ? { effort: pinned.effort } : {})
            }
          : {})
      }
    },
    workspace
  )
  if (effective.permissionMode !== 'default') {
    return effective
  }
  const { compatibilityKey: _old, ...selected } = effective
  const actual = { ...selected, permissionMode: 'own' }
  return { ...actual, compatibilityKey: pipelineV2Fingerprint(actual) }
}

export async function startWorkflowModel(
  runtime: WorkflowEngineEnvironment,
  launch: () => PipelineV2LaunchEnvironment,
  input: WorkflowStartInput,
  worktree: WorkflowRunWorkspace,
  readHostConfig?: () => string | undefined
) {
  const { envelope, workspace, values, identity, requestDigest } = await prepareWorkflowStart(
    runtime,
    input,
    worktree
  )
  const command = isWorkflowCommandProfile(envelope.body.pins)
    ? workflowCommandStages(envelope.body, 'admission')
    : undefined
  const mixed =
    command || isWorkflowMixedProfile(envelope.body.pins)
      ? lowerWorkflowMixed(envelope, 'admission')
      : undefined
  if (mixed && !command && !readHostConfig) {
    throw new WorkflowContractUnsupported('workflow.mixedLinear@1', 'admission')
  }
  const { stage, definition } = mixed ?? lowerWorkflowModel(envelope, 'admission')
  const plan = envelope.body.plan
  const bound = bindWorkflowValues(plan, stage.inputs, stage.inputSchema, values)
  const task = workflowModelPrompt(envelope, stage, bound.values)
  const id = `${command ? 'v3c' : mixed ? 'v3x' : 'v3m'}:${identity.slice(0, 48)}`
  const binding = await prepareWorkflowEngineBinding(
    runtime.templates,
    id,
    requestDigest,
    async () => {
      const commandTarget = command && (await workspaceCommandTarget(workspace))
      if (command) {
        await previewWorkspaceCommand(command.command.definition, workspace.path)
      }
      const effects =
        mixed && readHostConfig && !command
          ? await prepareMixedWorkflowEffects(readHostConfig(), envelope.body, mixed)
          : undefined
      const admission = PipelineV2Admission.parse({
        id,
        requestId: `workflow:${identity}`,
        workspace,
        definition,
        task,
        waitForSetup: false,
        effectiveExecutors: {
          [stage.id]: await resolveWorkflowModelExecutor(launch(), stage, workspace)
        },
        checkSnapshot: [],
        sourceRevision: await runtime.sourceRevision(workspace),
        baseCommit: await pipelineCommit(workspace.path)
      })
      return {
        ...input.pin,
        outputs: {},
        bindingEvidence: { inputs: bound.evidence, outputs: [] },
        admission,
        model: {
          runInput: values,
          boundInputDigest: digestPipelineJson(bound.values),
          ...(effects && { mixedRegistryDigest: effects.mixedRegistryDigest }),
          ...(command && {
            mixedRegistryDigest: envelope.body.pins.operations[command.operation.id].digest,
            commandTarget
          })
        }
      }
    }
  )
  const run = await runtime.store.createV2(binding.admission)
  runtime.wake()
  return {
    runId: id,
    state: run.state,
    revision: run.revision,
    key: binding.key,
    digest: binding.digest
  }
}

export async function readWorkflowModelRun(
  templates: Pick<WorkflowTemplatePort, 'engineRun' | 'resolve'>,
  run: PipelineV2Run
) {
  if (!isWorkflowModelRun(run.id)) {
    throw new Error('pipeline_not_found')
  }
  const { binding, envelope } = await readPinnedWorkflowRun(templates, run)
  if (isWorkflowCompositionRun(run.id)) {
    const { definition, models } = lowerWorkflowComposition(envelope, 'resume')
    const stage = models.find(({ id }) => id === run.stageId)
    const executor = stage && run.effectiveExecutors[stage.id]
    if (
      !stage ||
      !binding.model ||
      binding.model.mixedRegistryDigest !== envelope.digest ||
      definition.digest !== run.definitionDigest ||
      executor?.surface !== 'chat' ||
      executor.agent !== stage.executor.agent
    ) {
      throw new Error('pipeline_workflow_run_pin_mismatch')
    }
    const plan = envelope.body.plan
    const runInput = assertWorkflowInput(plan, binding.model.runInput)
    return {
      binding,
      plan,
      stage,
      runInput,
      executor,
      mixed: true,
      command: true,
      envelope
    }
  }
  const mixed = isWorkflowMixedRun(run.id)
  const command = isWorkflowCommandRun(run.id)
  const { stage, definition } = mixed
    ? lowerWorkflowMixed(envelope, 'resume')
    : lowerWorkflowModel(envelope, 'resume')
  const executor = run.effectiveExecutors[stage.id]
  if (
    !binding.model ||
    mixed !== Boolean(binding.model.mixedRegistryDigest) ||
    command !== isWorkflowCommandProfile(envelope.body.pins) ||
    command !== Boolean(binding.model.commandTarget) ||
    definition.digest !== run.definitionDigest ||
    executor?.surface !== 'chat' ||
    executor.agent !== stage.executor.agent
  ) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  const plan = envelope.body.plan
  const runInput = assertWorkflowInput(plan, binding.model.runInput)
  const bound = bindWorkflowValues(plan, stage.inputs, stage.inputSchema, runInput)
  if (
    workflowModelPrompt(envelope, stage, bound.values) !== run.task ||
    digestPipelineJson(bound.values) !== binding.model.boundInputDigest
  ) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  return { binding, plan, stage, runInput, executor, mixed, command, envelope }
}

export async function assertWorkflowModelExecutorAvailable(
  templates: Pick<WorkflowTemplatePort, 'engineRun' | 'resolve'>,
  run: PipelineV2Run,
  launch: PipelineV2LaunchEnvironment
) {
  const { stage, executor } = await readWorkflowModelRun(templates, run)
  const current = await resolveWorkflowModelExecutor(launch, stage, run.workspace, executor)
  if (current.compatibilityKey !== executor.compatibilityKey) {
    throw new WorkflowContractUnsupported('model.pinnedExecutor@1', 'resume')
  }
}
