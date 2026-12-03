import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { ParallelJournalPort } from './pipeline-parallel-store-port'
import * as z from 'zod'
import {
  decodePipelineJson,
  digestPipelineJson,
  encodePipelineJson,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import {
  assertWorkflowInput,
  bindWorkflowValues
} from '../../../../shared/pipelines/v3/workflow-bindings'
import { PipelineTargetSelector } from '../../../../shared/pipelines/v3/pipeline-v3-target'
import { isWorkflowMixedRun } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import {
  WorkflowReleaseKey,
  WorkflowContractUnsupported,
  workflowDigest,
  type WorkflowEnvelope,
  type WorkflowOperationStage
} from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowRunPin } from '../../../../shared/pipelines/v3/workflow-preview'
import {
  PipelineV2Admission,
  type PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { Worktree } from '../../../../shared/worktree/types'
import { pipelineCommit } from '../pipeline-evidence'
import {
  readWorkflowEngineBinding,
  workflowStartDigest,
  workflowStartIdentity,
  type WorkflowEngineEnvironment
} from './workflow-native-run-binding'
import type { PipelineResourceService } from './pipeline-resource-service'
import { OperationTargetPin } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import { lowerWorkflowOperation, isWorkflowOperationRun } from './workflow-operation-plan'
import { workflowOperationHost } from './workflow-operation-host'
import { prepareOperationProcess } from './pipeline-operation-process'
import { lowerWorkflowComposition } from './workflow-composition-plan'
import { lowerWorkflowMixed } from './workflow-mixed-plan'
import { isWorkflowCommandRun } from '../../../../shared/pipelines/v3/workflow-command-definition'
import {
  isWorkflowCommandProfile,
  isWorkflowCompositionRun,
  isWorkflowCompositionProfile,
  workflowCommandStages
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { previewWorkspaceCommand, workspaceCommandTarget } from './workflow-command-process'

export type WorkflowOperationAdmissionEnvironment = WorkflowEngineEnvironment & {
  resources: PipelineResourceService
  parallel?: Pick<ParallelJournalPort, 'read'>
  readHostConfig: () => string | undefined
}

const OperationBinding = lazyZodSchema(() =>
  z.strictObject({
    key: WorkflowReleaseKey,
    digest: workflowDigest,
    registryDigest: workflowDigest,
    runInput: z.record(z.string(), z.json()),
    entryTarget: OperationTargetPin,
    admission: PipelineV2Admission
  })
)
type EntryOperationBinding = z.infer<typeof OperationBinding>
export type WorkflowOperationBinding = Omit<EntryOperationBinding, 'entryTarget'> & {
  parallelProjectId?: string
  entryTarget?: EntryOperationBinding['entryTarget']
}

function readEntryOperationBinding(raw: unknown): EntryOperationBinding {
  const parsed = OperationBinding.parse(raw)
  if (
    encodePipelineJson(parsed) !== encodePipelineJson(raw) ||
    (parsed.entryTarget.namespace !== 'fixture.report' &&
      parsed.entryTarget.namespace !== 'workspace')
  ) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  return parsed
}

export function readWorkflowOperationBinding(
  raw: unknown,
  run: PipelineV2Run
): WorkflowOperationBinding {
  if (!isWorkflowMixedRun(run.id) && !isWorkflowCompositionRun(run.id)) {
    return readEntryOperationBinding(raw)
  }
  const { model, key, digest, admission } = readWorkflowEngineBinding(raw)
  if (!model?.mixedRegistryDigest) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  return {
    key,
    digest,
    admission,
    registryDigest: model.mixedRegistryDigest,
    runInput: model.runInput,
    entryTarget: model.commandTarget,
    parallelProjectId: model.parallelProjectId
  }
}

export async function resolveWorkflowOperationTarget(
  resources: PipelineResourceService,
  workspace: PipelineV2Run['workspace'],
  selector: WorkflowOperationStage['target'],
  key: unknown,
  kind: 'read' | 'write'
) {
  if (typeof key !== 'string') {
    throw new Error('pipeline_operation_target_key_invalid')
  }
  const resolved = await resources.preview(
    { ...workspace, kind: 'git' },
    PipelineTargetSelector.parse(selector),
    kind === 'read' ? 'observe' : 'write',
    key
  )
  if (resolved.code !== 'resolved') {
    throw new Error(resolved.code)
  }
  if (resolved.target.namespace !== 'fixture.report') {
    throw new Error('pipeline_operation_target_unavailable')
  }
  return resolved.target
}

export const workflowOperationRunId = (identity: string) => `v3-operation:${identity.slice(0, 48)}`

export async function startWorkflowOperation(
  runtime: WorkflowOperationAdmissionEnvironment,
  input: { pin: WorkflowRunPin; jsonText: string; requestId: string },
  worktree: Pick<Worktree, 'id' | 'instanceId' | 'repoId' | 'path' | 'hostId' | 'isArchived'>,
  assertAdmission?: (admission: PipelineV2Admission) => void
) {
  if (
    worktree.repoId !== input.pin.key.projectId ||
    !worktree.instanceId ||
    (worktree.hostId && worktree.hostId !== 'local') ||
    worktree.isArchived
  ) {
    throw new Error('pipeline_workspace_instance_changed')
  }
  const envelope = await runtime.templates.resolve(input.pin)
  const { definition, stages, entry } = lowerWorkflowOperation(envelope, 'admission')
  const { plan, pins } = envelope.body
  const command = isWorkflowCommandProfile(pins)
    ? workflowCommandStages(envelope.body, 'admission').command
    : undefined
  const values = assertWorkflowInput(plan, decodePipelineJson(input.jsonText))
  const workspace = {
    id: worktree.id,
    instanceId: worktree.instanceId,
    projectId: worktree.repoId,
    path: worktree.path,
    hostId: 'local' as const
  }
  await runtime.assertWorkspace(workspace)
  const identity = workflowStartIdentity(workspace.projectId, input.requestId)
  const id = workflowOperationRunId(identity)
  const requestDigest = workflowStartDigest(workspace, input.pin, values)
  const replay = await runtime.templates.engineRun(id)
  const host = command ? undefined : workflowOperationHost(runtime.readHostConfig())
  const registryDigest = host?.snapshot.digest ?? pins.operations[entry.id].digest
  for (const stage of stages) {
    host?.resolve(workspace.projectId, pins.operations[stage.id], 'admission')
    bindWorkflowValues(plan, stage.inputs, stage.inputSchema, values)
  }
  let binding: EntryOperationBinding
  if (replay) {
    if (replay.requestDigest !== requestDigest) {
      throw new Error('pipeline_request_conflict')
    }
    binding = readEntryOperationBinding(replay.data)
    if (binding.registryDigest !== registryDigest) {
      throw new WorkflowContractUnsupported('operation.registrySnapshot@1', 'admission')
    }
  } else {
    let entryTarget
    if (command) {
      await previewWorkspaceCommand(command.definition, workspace.path)
      entryTarget = await workspaceCommandTarget(workspace)
    } else {
      const operation = host!.resolve(workspace.projectId, pins.operations[entry.id], 'admission')
      const prepared = await prepareOperationProcess(operation).catch(() => undefined)
      if (!prepared) {
        throw new WorkflowContractUnsupported('operation.interpreter@1', 'admission')
      }
      await prepared.dispose()
      const { intent } = operation.manifest.body
      const bound = bindWorkflowValues(plan, entry.inputs, entry.inputSchema, values)
      entryTarget = await resolveWorkflowOperationTarget(
        runtime.resources,
        workspace,
        entry.target,
        bound.values[intent.instanceKeyFromInput],
        intent.kind
      )
    }
    const admission = PipelineV2Admission.parse({
      id,
      requestId: `workflow-operation:${identity}`,
      workspace,
      definition,
      task: encodePipelineJson({ workflow: input.pin, runInputDigest: digestPipelineJson(values) }),
      waitForSetup: false,
      effectiveExecutors: {},
      checkSnapshot: [],
      sourceRevision: await runtime.sourceRevision(workspace),
      baseCommit: await pipelineCommit(workspace.path)
    })
    assertAdmission?.(admission)
    const reserved: PipelineJsonObject = {
      ...input.pin,
      registryDigest,
      runInput: values,
      entryTarget,
      admission
    }
    binding = readEntryOperationBinding(
      await runtime.templates.reserveEngineRun(id, requestDigest, reserved)
    )
  }
  assertAdmission?.(binding.admission)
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

export async function validateWorkflowOperationBinding(
  templates: WorkflowEngineEnvironment['templates'],
  run: PipelineV2Run
) {
  if (!isWorkflowOperationRun(run) && !isWorkflowCompositionRun(run.id)) {
    throw new Error('pipeline_not_found')
  }
  const binding = readWorkflowOperationBinding((await templates.engineRun(run.id))?.data, run)
  const envelope = await templates.resolve({ key: binding.key, digest: binding.digest })
  assertWorkflowOperationBinding(run, binding, envelope)
  return { binding, envelope }
}

export function assertWorkflowOperationBinding(
  run: PipelineV2Run,
  binding: WorkflowOperationBinding,
  envelope: WorkflowEnvelope
) {
  const mixed = isWorkflowMixedRun(run.id)
  const command = isWorkflowCommandProfile(envelope.body.pins)
  const composition = isWorkflowCompositionRun(run.id)
  const { definition } = composition
    ? lowerWorkflowComposition(envelope, 'resume')
    : mixed
      ? lowerWorkflowMixed(envelope, 'resume')
      : lowerWorkflowOperation(envelope, 'resume')
  if (
    definition.digest !== run.definitionDigest ||
    binding.admission.id !== run.id ||
    binding.admission.definition.digest !== run.definitionDigest ||
    binding.admission.task !== run.task ||
    digestPipelineJson(binding.admission.workspace) !== digestPipelineJson(run.workspace) ||
    composition !== isWorkflowCompositionProfile(envelope.body.pins) ||
    (composition && binding.registryDigest !== envelope.digest) ||
    (mixed && command !== isWorkflowCommandRun(run.id)) ||
    (command
      ? binding.entryTarget?.namespace !== 'workspace'
      : binding.entryTarget?.namespace === 'workspace') ||
    (!mixed &&
      !composition &&
      command &&
      binding.admission.sourceRevision !== run.sourceRevision) ||
    ((mixed || composition) &&
      ((!command && binding.admission.sourceRevision !== run.sourceRevision) ||
        digestPipelineJson(binding.admission.checkSnapshot) !==
          digestPipelineJson(run.checkSnapshot) ||
        digestPipelineJson(binding.admission.effectiveExecutors) !==
          digestPipelineJson(run.effectiveExecutors)))
  ) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
}
