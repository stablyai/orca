import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { AutomationOwnerPrecondition } from '../../shared/automations/ownership/automation-owner-precondition'
import { hasAutomationSchedule } from '../../shared/automation-event-triggers'
import { SCHEDULED_START_WINDOW_MS } from '../../shared/automations/scheduling/automation-schedule-spread'

export function formatScheduleTiming(
  automation: Automation,
  owner?: AutomationOwnerPrecondition,
  now = Date.now()
): string[] {
  if (!hasAutomationSchedule(automation)) {
    return []
  }
  if (!automation.enabled) {
    return ['schedule status: paused']
  }
  if (owner?.selector.kind === 'orphan') {
    return ['schedule status: unavailable here (another host may schedule this automation)']
  }
  if (automation.nextRunAt > now) {
    return []
  }
  const minutes = SCHEDULED_START_WINDOW_MS / 60_000
  const timing =
    now - automation.nextRunAt <= SCHEDULED_START_WINDOW_MS
      ? 'due, within the normal start window'
      : 'past the normal start window'
  return [
    `schedule status: ${timing} (CLI clock; up to ${minutes} min for schedule spreading and scheduler tick)`,
    'scheduler evaluation: not reported by host'
  ]
}

export function formatRunStartLag(run: AutomationRun): string {
  if (run.trigger !== 'scheduled' || run.startedAt == null || run.notStarted) {
    return ''
  }
  // A refusal can stamp startedAt too. A skipped precheck did run the scheduled check.
  const hasStart =
    run.status === 'skipped_precheck' ||
    run.status === 'dispatching' ||
    run.status === 'dispatched' ||
    run.status === 'completed' ||
    (run.status === 'dispatch_failed' && run.launchedAt != null)
  if (!hasStart) {
    return ''
  }
  const lagSeconds = (run.startedAt - run.scheduledFor) / 1000
  return `\nstart lag: ${lagSeconds.toFixed(3)}s`
}
