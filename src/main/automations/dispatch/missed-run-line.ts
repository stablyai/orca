import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import { SCHEDULED_START_WINDOW_MS } from '#shared/automations/scheduling/automation-schedule-spread'
import type { AutomationTriggerRunContext } from '../automation-trigger-runs'
import type { RestartCatchUp } from './automation-restart-catch-up'

/** Some agents never report an end, and Orca gives up on those only after 6 hours. */
const MISSED_RUN_PLACE_MS = 60 * 60_000

type Launch = Parameters<AutomationTriggerRunContext['launch']>

/** Still at work, and started later than any on-time run. A launched run counts before its row says so. */
function takesPlace(run: AutomationRun, now: number): boolean {
  const startedAt = run.startedAt ?? now
  return (
    run.trigger === 'scheduled' &&
    !isFinalAutomationRunStatus(run.status) &&
    startedAt - run.scheduledFor > SCHEDULED_START_WINDOW_MS &&
    now - startedAt < MISSED_RUN_PLACE_MS
  )
}

/** Keeps one pass's missed runs to the limit this host's owner set; without one, every launch goes straight on. */
export function missedRunLine(
  ctx: AutomationTriggerRunContext,
  now: number,
  limit: number | null
): {
  ctx: AutomationTriggerRunContext
  /** Launches the oldest while places are free. The rest stay saved as pending, for the next pass to judge again. */
  launchOldest: () => Promise<RestartCatchUp | null>
} {
  const line: Launch[] = []
  const launch: AutomationTriggerRunContext['launch'] = (...args) => {
    const [automation, run] = args
    if (limit === null || automation.once || now - run.scheduledFor <= SCHEDULED_START_WINDOW_MS) {
      ctx.launch(...args)
    } else {
      line.push(args)
    }
  }
  const launchOldest = async (): Promise<RestartCatchUp | null> => {
    if (limit === null || line.length === 0) {
      return null
    }
    line.sort(([, a], [, b]) => a.scheduledFor - b.scheduledFor)
    const inLine = new Set(line.map(([, run]) => run.id))
    const taken = ctx.store
      .listAutomationRuns()
      .filter((run) => !inLine.has(run.id) && takesPlace(run, now)).length
    for (const args of line.splice(0, Math.max(0, limit - taken))) {
      ctx.launch(...args)
    }
    for (const [automation, , , afterCreate] of line) {
      // Unadvanced, the same occurrence is due again and finds this row.
      await afterCreate?.().catch((error: unknown) =>
        console.error('[automations] could not advance a waiting automation', automation.id, error)
      )
    }
    return line.length > 0
      ? {
          held: new Map(line.map(([automation, run]) => [automation.id, run])),
          stranded: new Set(),
          waited: true
        }
      : null
  }
  return { ctx: { ...ctx, launch }, launchOldest }
}
