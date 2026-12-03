import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { z } from 'zod'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  decodePipelineJson,
  encodePipelineJson,
  PIPELINE_JSON_CODEC
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertWorkflowInput } from '../../../../shared/pipelines/v3/workflow-bindings'
import type { WorkflowPlan } from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowRunParams } from '../../../../shared/rpc-contract/pipeline-v3-template-params'
import { callPipelineRpc } from './pipeline-api'
import { pipelineEditorCommandStarts } from './pipeline-editor-cache'
import { publishPipelineRetentionChange } from './pipeline-retention-events'
import type { WorkflowRunReceipt } from './PipelineWorkflowRunProgress'

type CommandStartInput = z.infer<typeof WorkflowRunParams> & { expectedRuntimeId: string }

export type CommandRunStart =
  | { kind: 'pending'; input: CommandStartInput; sending: boolean; error?: string }
  | { kind: 'accepted'; input: CommandStartInput; receipt: WorkflowRunReceipt }

const admissionRefusals = new Set([
  'permission_denied',
  'pipeline_runtime_identity_changed',
  'pipeline_workspace_instance_changed',
  'pipeline_workspace_already_bound',
  'pipeline_template_project_mismatch',
  'pipeline_definition_digest_mismatch',
  'pipeline_command_host_unsupported',
  'pipeline_command_program_unavailable',
  'pipeline_command_program_format',
  'pipeline_command_program_changed',
  'pipeline_command_script_changed',
  'pipeline_command_workspace_path',
  'pipeline_command_workspace_changed',
  'pipeline_command_file_invalid',
  'pipeline_command_file_changed'
])

function remember(digest: string, start: CommandRunStart | undefined) {
  if (start) {
    pipelineEditorCommandStarts.set(digest, start)
  } else {
    pipelineEditorCommandStarts.delete(digest)
  }
  publishPipelineRetentionChange()
}

export function newCommandStart(
  scope: Omit<CommandStartInput, 'inputs' | 'requestId'>,
  plan: WorkflowPlan,
  jsonText: string
): CommandStartInput {
  const values = assertWorkflowInput(plan, decodePipelineJson(jsonText))
  return {
    ...scope,
    requestId: `desktop-command:${createNonSecureContextUuid()}`,
    inputs: { codec: PIPELINE_JSON_CODEC, jsonText: encodePipelineJson(values) }
  }
}

export async function sendCommandStart(input: CommandStartInput, shown?: CommandRunStart) {
  if (pipelineEditorCommandStarts.get(input.digest) !== shown) {
    return
  }
  if (shown?.kind === 'pending' && (shown.sending || shown.input !== input)) {
    return
  }
  remember(input.digest, { kind: 'pending', input, sending: true })
  try {
    const receipt = await callPipelineRpc<WorkflowRunReceipt>('pipeline.v3.run.start', input)
    if (
      receipt.runtimeId !== input.expectedRuntimeId ||
      receipt.digest !== input.digest ||
      receipt.key.projectId !== input.key.projectId ||
      receipt.key.id !== input.key.id ||
      receipt.key.version !== input.key.version ||
      receipt.key.schemaVersion !== input.key.schemaVersion
    ) {
      throw new Error('pipeline_receipt_conflict')
    }
    remember(input.digest, { kind: 'accepted', input, receipt })
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause)
    if (
      shown?.kind !== 'pending' &&
      cause instanceof RuntimeRpcCallError &&
      admissionRefusals.has(error)
    ) {
      remember(input.digest, shown)
      throw cause
    }
    remember(input.digest, { kind: 'pending', input, sending: false, error })
  }
}
