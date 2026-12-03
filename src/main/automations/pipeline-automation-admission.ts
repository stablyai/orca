import { isDeepStrictEqual } from 'node:util'
import { hasAutomationSchedule } from '../../shared/automation-event-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  PipelineAutomationBinding,
  refusePipelineTrigger,
  type PipelineTriggerRefusal
} from '../../shared/pipelines/pipeline-trigger-contract'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { admitPipelineTrigger } from '../runtime/pipelines/pipeline-trigger-admission'
import {
  pipelineTriggerHost,
  pipelineTriggerRepo
} from '../runtime/pipelines/pipeline-trigger-host'
import { resolveAutomationRunTarget } from './ownership/run-target-resolution'

export function pipelineAutomationBindingRefusal(
  runtime: OrcaRuntimeService,
  automation: Automation,
  binding: PipelineAutomationBinding
): PipelineTriggerRefusal | null {
  const current = runtime
    .requireStore()
    .listAutomations?.()
    .find((row) => row.id === automation.id)
  const repo = pipelineTriggerRepo(runtime, binding.definition.projectId)
  if (!repo || repo.addedAt !== binding.repoAddedAt) {
    return 'unsupported_host'
  }
  if (
    !current?.enabled ||
    current.updatedAt !== automation.updatedAt ||
    !isDeepStrictEqual(current.pipelineTrigger, binding) ||
    current.executionTargetType !== 'local' ||
    current.executionTargetId !== 'local' ||
    current.schedulerOwner !== 'local_host_service' ||
    runtime.automationOwnerPrecondition(current.id)?.selector.kind !== 'self' ||
    current.once ||
    current.createdBy
  ) {
    return 'grant_denied'
  }
  return null
}

export async function runScheduledPipeline(
  runtime: OrcaRuntimeService,
  store: Store,
  automation: Automation,
  scheduledFor: number,
  isActive: () => boolean
) {
  const parsed = PipelineAutomationBinding.safeParse(automation.pipelineTrigger)
  if (!parsed.success || parsed.data.source.kind !== 'schedule') {
    return refusePipelineTrigger('unsupported_source')
  }
  const binding = parsed.data
  if (
    !hasAutomationSchedule(automation) ||
    automation.bot ||
    automation.on?.length ||
    automation.precheck ||
    automation.reuseSession ||
    automation.baseBranch ||
    automation.workspaceMode !== 'new_per_run' ||
    automation.setupDecision !== 'skip'
  ) {
    return refusePipelineTrigger('unsupported_source')
  }
  const authorize = (): PipelineTriggerRefusal | null => {
    if (!isActive()) {
      return 'unsupported_host'
    }
    const denied = pipelineAutomationBindingRefusal(runtime, automation, binding)
    if (denied) {
      return denied
    }
    const target = resolveAutomationRunTarget(store, automation)
    return target.ok && 'repo' in target && target.repo.id === binding.definition.projectId
      ? null
      : 'unsupported_host'
  }
  const repo = pipelineTriggerRepo(runtime, binding.definition.projectId)
  const host = repo && pipelineTriggerHost(runtime, repo)
  const { source: _source, bindingDigest: _digest, repoAddedAt: _addedAt, ...target } = binding
  return host
    ? await admitPipelineTrigger(
        host,
        {
          target,
          identity: { kind: 'schedule', automationId: automation.id, scheduledFor }
        },
        authorize
      )
    : refusePipelineTrigger('unsupported_host')
}
