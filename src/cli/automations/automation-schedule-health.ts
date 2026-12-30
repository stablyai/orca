import { hasAutomationSchedule } from '#shared/automation-event-triggers'
import type { Automation } from '#shared/automations/automation-definition'
import {
  getAutomationRunOccurrenceAt,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import { isKnownTimeZone } from '#shared/automations/scheduling/automation-schedule-calendar'
import { latestAutomationOccurrenceAtOrBefore } from '#shared/automations/scheduling/automation-schedule-occurrences'
import { SCHEDULED_START_WINDOW_MS } from '#shared/automations/scheduling/automation-schedule-spread'
import { getOptionalPositiveIntegerValueFlag } from '../orchestration/numeric-flags'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  AUTOMATION_RUNS_PAGE_SIZE,
  automationRunsRpc,
  readAutomationRunsPage
} from './automation-runs-paging'

type Options = { slots: number; noWorkExit?: number }
type Outcome = 'completed' | 'no_work' | 'no_completion' | 'unknown'
type Slot = { scheduledFor: number; outcome: Outcome }

export function scheduleHealthOptions(flags: Map<string, string | boolean>): Options | undefined {
  const slots = getOptionalPositiveIntegerValueFlag(flags, 'health-slots')
  const noWorkExit = getOptionalPositiveIntegerValueFlag(flags, 'no-work-exit')
  if (slots === undefined) {
    if (noWorkExit !== undefined) {
      throw new RuntimeClientError('invalid_argument', '--no-work-exit requires --health-slots.')
    }
    return undefined
  }
  if (slots > AUTOMATION_RUNS_PAGE_SIZE) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--health-slots accepts at most ${AUTOMATION_RUNS_PAGE_SIZE} slots.`
    )
  }
  return { slots, noWorkExit }
}

function runOutcome(run: AutomationRun, end: number, now: number, noWorkExit?: number): Outcome {
  if (run.status !== 'completed' && run.status !== 'skipped_precheck') {
    return 'no_completion'
  }
  const check = run.precheckResult
  const start = run.status === 'completed' ? run.startedAt : check?.startedAt
  if (start == null || !Number.isSafeInteger(start) || start < run.scheduledFor || start > now) {
    return 'unknown'
  }
  if (start > end) {
    return 'no_completion'
  }
  if (run.status === 'completed') {
    return 'completed'
  }
  if (
    !check ||
    !Number.isSafeInteger(check.completedAt) ||
    check.completedAt < start ||
    check.completedAt > now
  ) {
    return 'unknown'
  }
  return noWorkExit !== undefined &&
    check.exitCode === noWorkExit &&
    check.error === null &&
    check.timedOut === false
    ? 'no_work'
    : 'no_completion'
}

function slotOutcome(
  runs: AutomationRun[],
  at: number,
  end: number,
  now: number,
  options: Options
): Outcome {
  // A retry can complete a slot. Folded refusals only prove their two endpoints.
  const outcomes = new Set<Outcome>()
  for (const run of runs) {
    if (run.scheduledFor === at || getAutomationRunOccurrenceAt(run) === at) {
      outcomes.add(
        (run.occurrenceCount ?? 1) > 1
          ? 'no_completion'
          : runOutcome(run, end, now, options.noWorkExit)
      )
    }
  }
  if (outcomes.has('completed')) {
    return 'completed'
  }
  if (outcomes.has('no_work')) {
    return 'no_work'
  }
  return outcomes.size === 0 || outcomes.has('unknown') ? 'unknown' : 'no_completion'
}

function recentSlots(
  automation: Automation,
  runs: AutomationRun[],
  options: Options,
  now: number
): Slot[] {
  const { rrule, dtstart, timezone } = automation
  const slots: Slot[] = []
  let cursor = now
  while (slots.length < options.slots) {
    const at = latestAutomationOccurrenceAtOrBefore(rrule, dtstart, cursor, timezone)
    if (at === null) {
      break
    }
    // A short cadence closes the previous start window as soon as the next slot begins.
    const end = Math.min(cursor, at + SCHEDULED_START_WINDOW_MS)
    if (end < now) {
      slots.push({ scheduledFor: at, outcome: slotOutcome(runs, at, end, now, options) })
    }
    cursor = at - 1
  }
  return slots
}

function report(state: Outcome | 'inactive', slots: Slot[]) {
  return {
    state,
    completed: slots.filter((s) => s.outcome === 'completed').length,
    noWork: slots.filter((s) => s.outcome === 'no_work').length,
    slots
  }
}

export async function readScheduleHealth(
  client: RuntimeClient,
  automation: Automation,
  options: Options
) {
  if (!automation.enabled || automation.once || !hasAutomationSchedule(automation)) {
    return report('inactive', [])
  }
  if (
    !Number.isSafeInteger(automation.dtstart) ||
    !automation.timezone ||
    !isKnownTimeZone(automation.timezone)
  ) {
    return report('unknown', [])
  }
  // Don't close another slot while waiting on a remote history page.
  const now = Date.now()
  const page = await readAutomationRunsPage(automationRunsRpc(client), {
    automationId: automation.id,
    limit: AUTOMATION_RUNS_PAGE_SIZE
  })
  const runs = page.result.runs.filter(
    (run) =>
      run.automationId === automation.id &&
      run.trigger === 'scheduled' &&
      !run.rerun &&
      (!run.scheduledTimezone || run.scheduledTimezone === automation.timezone)
  )
  let slots: Slot[]
  try {
    slots = recentSlots(automation, runs, options, now)
  } catch {
    // A newer host may have a schedule this CLI cannot parse.
    return report('unknown', [])
  }
  if (slots.length < options.slots || slots.some((s) => s.outcome === 'unknown')) {
    return report('unknown', slots)
  }
  if (slots.some((s) => s.outcome === 'completed')) {
    return report('completed', slots)
  }
  return report(slots.some((s) => s.outcome === 'no_work') ? 'no_work' : 'no_completion', slots)
}
