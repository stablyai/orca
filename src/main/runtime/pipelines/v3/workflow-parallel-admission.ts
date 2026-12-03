import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import * as z from 'zod'
import {
  decodePipelineJson,
  digestPipelineJson,
  encodePipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertDataValue } from '../../../../shared/pipelines/v3/data-schema'
import {
  ParallelBranchPin,
  type ParallelScope
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import {
  assertWorkflowInput,
  type WorkflowAcceptedVisit,
  bindWorkflowValues
} from '../../../../shared/pipelines/v3/workflow-bindings'
import {
  WorkflowReleaseKey,
  workflowDigest,
  type WorkflowEnvelope
} from '../../../../shared/pipelines/v3/workflow-contract'
import {
  PipelineV2Admission,
  type PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorkflowRunPin } from '../../../../shared/pipelines/v3/workflow-preview'
import { pipelineCommit } from '../pipeline-evidence'
import {
  isWorkflowParallelRun,
  readPinnedWorkflowRun,
  type WorkflowEngineEnvironment
} from './workflow-native-run-binding'
import { previewWorkspaceCommand, supportsWorkspaceCommandHost } from './workflow-command-process'
import { lowerWorkflowParallel } from './workflow-parallel-plan'
import { workflowParallelExtension } from '../../../../shared/pipelines/v3/workflow-parallel-validation'
import { isProjectedParallelStage } from './pipeline-parallel-authority'
import { lowerWorkflowComposition } from './workflow-composition-plan'
import type { NativeWorkflowModelStage } from './workflow-model-plan'
import { pinParallelInputs } from './pipeline-parallel-inputs'

const EngineBinding = lazyZodSchema(() =>
  z.strictObject({
    lane: z.literal('parallel'),
    key: WorkflowReleaseKey,
    digest: workflowDigest,
    admission: PipelineV2Admission,
    resourceProjectId: z.string().min(1),
    input: z.record(z.string(), z.json()),
    pins: z.array(ParallelBranchPin)
  })
)
export type WorkflowParallelBinding = z.infer<typeof EngineBinding>

function readParallelBinding(raw: unknown): WorkflowParallelBinding {
  const binding = EngineBinding.parse(raw)
  if (encodePipelineJson(binding) !== encodePipelineJson(raw)) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  return binding
}

export async function startWorkflowParallel(
  runtime: WorkflowEngineEnvironment,
  input: { pin: WorkflowRunPin; jsonText: string; requestId: string },
  worktree: Pick<
    Worktree,
    'id' | 'instanceId' | 'repoId' | 'projectId' | 'path' | 'hostId' | 'isArchived'
  >
) {
  if (
    worktree.repoId !== input.pin.key.projectId ||
    !worktree.instanceId ||
    (worktree.hostId && worktree.hostId !== 'local') ||
    worktree.isArchived
  ) {
    throw new Error('pipeline_workspace_instance_changed')
  }
  if (!supportsWorkspaceCommandHost()) {
    throw new Error('pipeline_command_host_unsupported')
  }
  const envelope = await runtime.templates.resolve(input.pin)
  const lowered = lowerWorkflowParallel(envelope)
  const plan = envelope.body.plan
  const values = assertWorkflowInput(plan, decodePipelineJson(input.jsonText))
  const workspace = {
    id: worktree.id,
    instanceId: worktree.instanceId,
    projectId: worktree.repoId,
    path: worktree.path,
    hostId: 'local' as const
  }
  await runtime.assertWorkspace(workspace)
  const identity = digestPipelineJson({
    projectId: workspace.projectId,
    requestId: input.requestId
  })
  const id = `v3p:${identity.slice(0, 48)}`
  const inputDigest = digestPipelineJson(values)
  const requestDigest = digestPipelineJson({ workspace, ...input.pin, inputDigest })
  const replay = await runtime.templates.engineRun(id)
  let binding: WorkflowParallelBinding
  if (replay) {
    if (replay.requestDigest !== requestDigest) {
      throw new Error('pipeline_request_conflict')
    }
    binding = readParallelBinding(replay.data)
  } else {
    for (const { command } of lowered.commands.values()) {
      await previewWorkspaceCommand(command.definition)
    }
    const sourceRevision = await runtime.sourceRevision(workspace)
    const baseCommit = await pipelineCommit(workspace.path)
    const bound = bindWorkflowValues(plan, lowered.stage.inputs, lowered.stage.inputSchema, values)
    const pins = pinParallelInputs(
      encodePipelineJson,
      lowered.extension,
      bound.values,
      ({ stageId, input: item }) => {
        const { operation } = lowered.commands.get(stageId)!
        assertDataValue(item, operation.inputSchema, plan.$defs)
        return {
          stageDigest: digestPipelineJson(operation),
          sourceCommit: baseCommit,
          dependencyDigests: {
            source: sourceRevision,
            command: envelope.body.pins.operations[stageId].digest
          }
        }
      }
    )
    const admission = PipelineV2Admission.parse({
      id,
      requestId: `workflow:${identity}`,
      workspace,
      definition: lowered.definition,
      task: encodePipelineJson({ workflow: input.pin, inputDigest }),
      waitForSetup: false,
      effectiveExecutors: {},
      checkSnapshot: [],
      sourceRevision,
      baseCommit
    })
    binding = readParallelBinding(
      await runtime.templates.reserveEngineRun(id, requestDigest, {
        lane: 'parallel',
        ...input.pin,
        admission,
        resourceProjectId: worktree.projectId ?? worktree.repoId,
        input: values,
        pins
      })
    )
  }
  const run = await runtime.store.createV2(binding.admission)
  runtime.wake()
  return {
    runId: run.id,
    state: run.state,
    revision: run.revision,
    key: binding.key,
    digest: binding.digest
  }
}

export type LoadedWorkflowParallel = {
  binding: WorkflowParallelBinding
  envelope: WorkflowEnvelope
  plan: ReturnType<typeof lowerWorkflowParallel>
  models?: ReadonlyMap<string, NativeWorkflowModelStage>
}

export async function loadWorkflowParallel(
  templates: WorkflowEngineEnvironment['templates'],
  run: PipelineV2Run,
  visit = { stageId: run.stageId, id: run.currentVisitId }
): Promise<LoadedWorkflowParallel | undefined> {
  if (isProjectedParallelStage({ ...run, stageId: visit.stageId })) {
    const { binding, envelope } = await readPinnedWorkflowRun(templates, run)
    const { groups, models, commands, definition } = lowerWorkflowComposition(envelope, 'resume')
    const stage = groups.find(({ id }) => id === visit.stageId)
    if (!stage || !binding.model?.parallelProjectId || definition.digest !== run.definitionDigest) {
      throw new Error('pipeline_workflow_run_pin_mismatch')
    }
    return {
      binding: {
        lane: 'parallel',
        key: binding.key,
        digest: binding.digest,
        admission: binding.admission,
        resourceProjectId: binding.model.parallelProjectId,
        input: binding.model.runInput,
        pins: []
      },
      envelope,
      models: new Map(models.map((model) => [model.id, model])),
      plan: {
        stage,
        extension: workflowParallelExtension(stage),
        commands: new Map(commands.map((entry) => [entry.operation.id, entry])),
        definition
      }
    }
  }
  if (!isWorkflowParallelRun(run.id) || visit.id !== run.currentVisitId) {
    return undefined
  }
  const row = await templates.engineRun(run.id)
  if (
    !row ||
    !row.data ||
    typeof row.data !== 'object' ||
    !('lane' in row.data) ||
    row.data.lane !== 'parallel'
  ) {
    return undefined
  }
  const binding = readParallelBinding(row.data)
  const envelope = await templates.resolve({ key: binding.key, digest: binding.digest })
  const plan = lowerWorkflowParallel(envelope, 'resume')
  const admitted = binding.admission
  if (
    admitted.id !== run.id ||
    run.definitionDigest !== plan.definition.digest ||
    run.definitionDigest !== admitted.definition.digest ||
    admitted.task !== run.task ||
    admitted.definition.entryStageId !== run.stageId ||
    digestPipelineJson(admitted.workspace) !== digestPipelineJson(run.workspace) ||
    digestPipelineJson(admitted.checkSnapshot) !== digestPipelineJson(run.checkSnapshot)
  ) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  return { binding, envelope, plan }
}

export function workflowParallelScope(
  binding: WorkflowParallelBinding,
  run: PipelineV2Run,
  visit = { stageId: run.stageId, id: run.currentVisitId }
): ParallelScope {
  return {
    runId: run.id,
    visitId: visit.id,
    stageId: visit.stageId,
    hostId: run.workspace.hostId,
    projectId: binding.resourceProjectId,
    workspaceId: run.workspace.id,
    workspaceInstanceId: run.workspace.instanceId
  }
}

export function bindWorkflowParallelPins(
  loaded: LoadedWorkflowParallel,
  sourceRevision: string,
  sourceCommit: string | null,
  predecessors: readonly WorkflowAcceptedVisit[]
) {
  const { plan } = loaded.envelope.body
  const { stage, extension, commands } = loaded.plan
  const bound = bindWorkflowValues(
    plan,
    stage.inputs,
    stage.inputSchema,
    loaded.binding.input,
    predecessors
  )
  return pinParallelInputs(encodePipelineJson, extension, bound.values, ({ stageId, input }) => {
    const member = commands.get(stageId)?.operation ?? loaded.models?.get(stageId)
    if (!member) {
      throw new Error('pipeline_parallel_child_invalid')
    }
    assertDataValue(input, member.inputSchema, plan.$defs)
    const dependency: Record<string, string> =
      member.kind === 'model'
        ? { model: digestPipelineJson(loaded.binding.admission.effectiveExecutors[stageId]) }
        : { command: loaded.envelope.body.pins.operations[stageId].digest }
    return {
      sourceCommit,
      stageDigest: digestPipelineJson(member),
      dependencyDigests: {
        ...dependency,
        source: sourceRevision,
        bindings: digestPipelineJson(bound.evidence)
      }
    }
  })
}
