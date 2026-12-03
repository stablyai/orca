import type { Automation } from '../../shared/automations/automation-definition'
import type { PipelineTriggerResult } from '../../shared/pipelines/pipeline-trigger-contract'
import type { AutomationTriggerRunContext } from './automation-trigger-runs'

export type ScheduledPipelineAdmission = (
  automation: Automation,
  scheduledFor: number,
  isActive: () => boolean
) => Promise<PipelineTriggerResult>

export function pipelineScheduleContext(
  pending: Set<string>,
  admit: ScheduledPipelineAdmission | undefined,
  isActive: () => boolean
): Pick<AutomationTriggerRunContext, 'admitScheduledPipeline' | 'launchPipelineOccurrence'> {
  return {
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
  }
}
