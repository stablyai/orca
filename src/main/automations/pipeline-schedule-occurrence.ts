import type { Automation } from '../../shared/automations/automation-definition'
import type { PipelineTriggerResult } from '../../shared/pipelines/pipeline-trigger-contract'
import type { AutomationTriggerRunContext } from './automation-trigger-runs'

export type ScheduledPipelineAdmission = (
  automation: Automation,
  scheduledFor: number,
  isActive: () => boolean
) => Promise<PipelineTriggerResult>

type PipelineScheduleContext = Pick<
  AutomationTriggerRunContext,
  'admitScheduledPipeline' | 'launchPipelineOccurrence'
>

export function createPipelineScheduleContext(admit: ScheduledPipelineAdmission | undefined) {
  const pending = new Set<string>()
  return (isActive: () => boolean): PipelineScheduleContext => ({
    admitScheduledPipeline: admit
      ? (automation, scheduledFor) => admit(automation, scheduledFor, isActive)
      : undefined,
    launchPipelineOccurrence: (id, work) => {
      if (!isActive() || pending.has(id)) {
        return
      }
      pending.add(id)
      void work()
        .catch((error: unknown) => console.error('[automations] workflow schedule failed', error))
        .finally(() => pending.delete(id))
    }
  })
}

export function requireManualAutomation(automation: Automation | undefined): Automation {
  if (!automation || automation.pipelineTrigger) {
    throw new Error(
      automation ? 'pipeline_trigger_manual_request_required' : 'Automation not found.'
    )
  }
  return automation
}
