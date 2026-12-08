import { parseCronExpression } from '../../../shared/automations/scheduling/automation-schedule-parsing'
import { nextAutomationOccurrenceAfter } from '../../../shared/automations/scheduling/automation-schedule-occurrences'
import { isKnownTimeZone } from '../../../shared/automations/scheduling/automation-schedule-calendar'
import type { KnowledgeMaintenanceInput } from '../../../shared/knowledge/knowledge-maintenance'
import type { KnowledgeMaintenanceStateValue } from './knowledge-maintenance-state'

export function nextKnowledgeMaintenanceSlot(
  input: KnowledgeMaintenanceInput,
  after: number
): number {
  parseCronExpression(input.cron, { strictInput: true })
  if (!isKnownTimeZone(input.timezone)) {
    throw new Error('Knowledge maintenance needs a valid IANA time zone')
  }
  return nextAutomationOccurrenceAfter(input.cron, after, after, input.timezone)
}

export function prepareKnowledgeMaintenanceSchedule(
  input: KnowledgeMaintenanceInput,
  previous: KnowledgeMaintenanceStateValue | null
): KnowledgeMaintenanceStateValue {
  const next = nextKnowledgeMaintenanceSlot(input, input.now)
  return previous?.cron === input.cron && previous.timezone === input.timezone
    ? previous
    : {
        cron: input.cron,
        timezone: input.timezone,
        nextSlot: next,
        running: previous?.running ?? null,
        last: previous?.last ?? null
      }
}
