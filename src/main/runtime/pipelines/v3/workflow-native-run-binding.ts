import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import * as z from 'zod'
import {
  decodePipelineJson,
  digestPipelineJson,
  encodePipelineJson,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertWorkflowInput } from '../../../../shared/pipelines/v3/workflow-bindings'
import {
  WorkflowReleaseKey,
  workflowDigest
} from '../../../../shared/pipelines/v3/workflow-contract'
import {
  PipelineV2Admission,
  type PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { WorkflowTemplatePort } from './workflow-template-port'
import type { WorkflowRunPin } from '../../../../shared/pipelines/v3/workflow-preview'
import type { Worktree } from '../../../../shared/worktree/types'
import type { PipelineStorePort } from '../pipeline-store-port'
import { TargetPin } from '../../../../shared/pipelines/v3/pipeline-v3-target'

export type WorkflowEngineEnvironment = {
  templates: WorkflowTemplatePort
  store: Pick<PipelineStorePort, 'createV2' | 'getV2'>
  sourceRevision: (workspace: PipelineV2Run['workspace']) => Promise<string>
  assertWorkspace: (workspace: PipelineV2Run['workspace']) => Promise<void>
  wake: () => void
}
export type WorkflowStartInput = { pin: WorkflowRunPin; jsonText: string; requestId: string }
export type WorkflowRunWorkspace = Pick<
  Worktree,
  'id' | 'instanceId' | 'repoId' | 'path' | 'hostId' | 'isArchived'
>

export function workflowStartIdentity(projectId: string, requestId: string) {
  return digestPipelineJson({ projectId, requestId })
}

export const isRetiredWorkflowRun = (id: string) => /^v3a?:[0-9a-f]{48}$/.test(id)
export const isWorkflowParallelRun = (id: string) => /^v3p:[0-9a-f]{48}$/.test(id)

export function workflowStartDigest(
  workspace: PipelineV2Run['workspace'],
  pin: WorkflowRunPin,
  values: PipelineJsonObject
) {
  return digestPipelineJson({
    workspace,
    key: pin.key,
    digest: pin.digest,
    inputDigest: digestPipelineJson(values)
  })
}

export async function prepareWorkflowStart(
  runtime: WorkflowEngineEnvironment,
  input: WorkflowStartInput,
  worktree: WorkflowRunWorkspace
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
  const values = assertWorkflowInput(envelope.body.plan, decodePipelineJson(input.jsonText))
  const workspace = {
    id: worktree.id,
    instanceId: worktree.instanceId,
    projectId: worktree.repoId,
    path: worktree.path,
    hostId: 'local' as const
  }
  await runtime.assertWorkspace(workspace)
  const identity = workflowStartIdentity(workspace.projectId, input.requestId)
  const requestDigest = workflowStartDigest(workspace, input.pin, values)
  return { envelope, workspace, values, identity, requestDigest }
}

const EngineBinding = lazyZodSchema(() =>
  z.strictObject({
    key: WorkflowReleaseKey,
    digest: workflowDigest,
    outputs: z.record(z.string(), z.json()),
    bindingEvidence: z.strictObject({ inputs: z.array(z.json()), outputs: z.array(z.json()) }),
    admission: PipelineV2Admission,
    model: z
      .strictObject({
        runInput: z.record(z.string(), z.json()),
        boundInputDigest: workflowDigest,
        mixedRegistryDigest: workflowDigest.optional(),
        commandTarget: TargetPin.optional(),
        parallelProjectId: z.string().min(1).optional()
      })
      .optional()
  })
)

export function readWorkflowEngineBinding(raw: unknown) {
  const parsed = EngineBinding.parse(raw)
  if (encodePipelineJson(parsed) !== encodePipelineJson(raw)) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  return parsed
}
export type WorkflowEngineBinding = ReturnType<typeof readWorkflowEngineBinding>

export async function prepareWorkflowEngineBinding(
  templates: Pick<WorkflowTemplatePort, 'engineRun' | 'reserveEngineRun'>,
  id: string,
  requestDigest: string,
  prepare: () => Promise<PipelineJsonObject>
) {
  const replay = await templates.engineRun(id)
  if (replay) {
    if (requestDigest !== replay.requestDigest) {
      throw new Error('pipeline_request_conflict')
    }
    return readWorkflowEngineBinding(replay.data)
  }
  return readWorkflowEngineBinding(
    await templates.reserveEngineRun(id, requestDigest, await prepare())
  )
}

export async function readPinnedWorkflowRun(
  templates: Pick<WorkflowTemplatePort, 'engineRun' | 'resolve'>,
  run: PipelineV2Run
) {
  const binding = readWorkflowEngineBinding((await templates.engineRun(run.id))?.data)
  const envelope = await templates.resolve({ key: binding.key, digest: binding.digest })
  const admitted = binding.admission
  if (
    admitted.id !== run.id ||
    admitted.definition.digest !== run.definitionDigest ||
    admitted.task !== run.task ||
    digestPipelineJson(admitted.workspace) !== digestPipelineJson(run.workspace) ||
    digestPipelineJson(admitted.checkSnapshot) !== digestPipelineJson(run.checkSnapshot) ||
    digestPipelineJson(admitted.effectiveExecutors) !== digestPipelineJson(run.effectiveExecutors)
  ) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  return { binding, envelope }
}
