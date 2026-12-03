import {
  isPipelineV3TriggerTarget,
  PipelineTriggerTarget,
  refusePipelineTrigger,
  type PipelineTriggerRefusal,
  type PipelineTriggerResult
} from '../../../shared/pipelines/pipeline-trigger-contract'
import { decodePipelineJson, encodePipelineJson } from '../../../shared/pipelines/v3/canonical-json'
import type { PipelineTriggerJournalPort, PipelineTriggerRequest } from './pipeline-trigger-journal'

export type PipelineTriggerAuthority = () => PipelineTriggerRefusal | null

export type PipelineTriggerAdmissionPort = {
  journal: PipelineTriggerJournalPort
  project?: NonNullable<PipelineTriggerRequest['project']>
  start(
    request: PipelineTriggerRequest,
    admissionId: string,
    authorize: PipelineTriggerAuthority
  ): Promise<string | undefined>
  lookup(request: PipelineTriggerRequest, runId: string, admissionId: string): Promise<boolean>
}

export class PipelineTriggerDenied extends Error {
  constructor(readonly refusal: PipelineTriggerRefusal) {
    super(refusal)
  }
}

export function canonicalPipelineTriggerTarget(
  target: PipelineTriggerTarget
): PipelineTriggerTarget {
  if (!isPipelineV3TriggerTarget(target)) {
    return target
  }
  try {
    return {
      ...target,
      inputs: {
        ...target.inputs,
        jsonText: encodePipelineJson(decodePipelineJson(target.inputs.jsonText))
      }
    }
  } catch {
    throw new PipelineTriggerDenied('invalid_inputs')
  }
}

export function pipelineTriggerAdmissionRefusal(error: unknown): PipelineTriggerRefusal | null {
  if (error instanceof PipelineTriggerDenied) {
    return error.refusal
  }
  if (!(error instanceof Error)) {
    return null
  }
  switch (error.message) {
    case 'pipeline_template_disabled':
    case 'pipeline_template_unavailable_or_changed':
    case 'pipeline_definition_digest_mismatch':
      return 'definition_unavailable'
    case 'pipeline_check_stage_retired':
      return 'unsupported_workflow'
    case 'pipeline_project_checks_unconfigured':
    case 'pipeline_permission_mode_unsupported':
      return 'grant_denied'
    case 'pipeline_command_host_unsupported':
    case 'pipeline_command_program_unavailable':
    case 'pipeline_command_program_changed':
    case 'pipeline_command_program_format':
    case 'pipeline_command_script_changed':
    case 'pipeline_command_workspace_path':
    case 'pipeline_command_file_invalid':
    case 'pipeline_local_git_only':
    case 'pipeline_agent_unavailable':
    case 'pipeline_surface_unavailable':
    case 'pipeline_model_unavailable':
    case 'pipeline_effort_unavailable':
    case 'pipeline_model_transport_unavailable':
    case 'pipeline_workspace_instance_changed':
      return 'unsupported_host'
    case 'pipeline_context_budget':
      return 'invalid_inputs'
    default:
      return null
  }
}

export async function admitPipelineTrigger(
  port: PipelineTriggerAdmissionPort,
  request: PipelineTriggerRequest,
  authorize: PipelineTriggerAuthority
): Promise<PipelineTriggerResult> {
  const target = PipelineTriggerTarget.safeParse(request.target)
  if (!target.success) {
    return refusePipelineTrigger('invalid_inputs')
  }
  const denied = authorize()
  if (denied) {
    return refusePipelineTrigger(denied)
  }
  const v3 = isPipelineV3TriggerTarget(target.data)
  if (v3 && !port.project) {
    return refusePipelineTrigger('unsupported_host')
  }
  try {
    request = {
      ...request,
      target: canonicalPipelineTriggerTarget(target.data),
      ...(v3 ? { project: port.project } : {})
    }
  } catch (error) {
    if (error instanceof PipelineTriggerDenied) {
      return refusePipelineTrigger(error.refusal)
    }
    throw error
  }
  const reservation = await port.journal.reserve(request)
  if (reservation.kind === 'conflict') {
    return refusePipelineTrigger('request_conflict')
  }
  const { admissionId } = reservation
  if (reservation.kind === 'replay') {
    const { result } = reservation
    if (result.status === 'refused' || (result.status === 'admitted' && !v3)) {
      return result
    }
    const verified = await port.lookup(request, result.runId, admissionId)
    const revoked = v3 && authorize()
    if (revoked) {
      return refusePipelineTrigger(revoked)
    }
    if (!verified) {
      return { status: 'reconciliation_required', runId: result.runId }
    }
    if (result.status === 'admitted') {
      return result
    }
    return await port.journal.settle(admissionId, { status: 'admitted', runId: result.runId })
  }
  const { runId } = reservation
  const revoked = authorize()
  if (revoked) {
    return await port.journal.settle(admissionId, refusePipelineTrigger(revoked))
  }
  let created: string | undefined
  try {
    created = await port.start(request, admissionId, authorize)
  } catch (error) {
    const code = pipelineTriggerAdmissionRefusal(error)
    if (code) {
      return await port.journal.settle(admissionId, refusePipelineTrigger(code))
    }
  }
  if ((!v3 && created === runId) || (await port.lookup(request, runId, admissionId))) {
    const revoked = v3 && authorize()
    if (revoked) {
      return refusePipelineTrigger(revoked)
    }
    return await port.journal.settle(admissionId, { status: 'admitted', runId })
  }
  return { status: 'reconciliation_required', runId }
}
