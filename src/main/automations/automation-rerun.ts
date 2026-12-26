import type { Automation } from '../../shared/automations/automation-definition'
import {
  getAutomationRunOccurrenceAt,
  isFinalAutomationRunStatus,
  type AutomationRun,
  type AutomationRunStarter
} from '../../shared/automations/history/automation-run'
import type { Store } from '../persistence/loading-store/store'
import { isSlashCommandPrompt } from './automation-event-prompt'
import { latestAutomationEvent } from './automation-trigger-runs'
import { botTakesSavedEvent, savedEventRefusal } from './bot-automation-github-repos'
import type { AutomationRunWriter } from './run-history/run-writer'

type ManualRunOccurrence =
  Parameters<AutomationRunWriter['createRun']> extends [unknown, ...infer Rest] ? Rest : never

/** What a manual run is for: now, or the time and event of the run it retries. */
export function manualRunOccurrence(
  store: Pick<Store, 'listAutomationRuns' | 'getBots'>,
  automation: Automation,
  startedBy: AutomationRunStarter | undefined,
  rerunRunId: string | undefined
): ManualRunOccurrence {
  const bot = automation.bot && store.getBots().find((entry) => entry.id === automation.bot?.botId)
  if (rerunRunId === undefined) {
    const event = latestAutomationEvent(
      store,
      automation,
      (saved) => !bot || botTakesSavedEvent(bot, saved)
    )
    return [Date.now(), 'manual', event, undefined, startedBy]
  }
  const source = automationRerunSource(store, automation.id, rerunRunId)
  const refusal = bot && savedEventRefusal(bot, source.event)
  if (refusal) {
    throw new Error(refusal)
  }
  const due = getAutomationRunOccurrenceAt(source)
  return [due, 'manual', source.event, undefined, startedBy, source]
}

/** The finished run a Rerun retries; anything else is refused, never run for now instead. */
function automationRerunSource(
  store: Pick<Store, 'listAutomationRuns'>,
  automationId: string,
  runId: string
): AutomationRun {
  const source = store.listAutomationRuns(automationId).find((entry) => entry.id === runId)
  if (!source) {
    throw new Error('That run is no longer in the history. Refresh and try again.')
  }
  if (!isFinalAutomationRunStatus(source.status)) {
    throw new Error('That run has not finished yet.')
  }
  return source
}

/** Appended, so the sent text still starts with the saved prompt (captureAutomationRunMessage). */
export function withAutomationRerunContext(
  text: string,
  run: Pick<AutomationRun, 'rerun' | 'event' | 'scheduledFor' | 'scheduledTimezone'>
): string {
  // Trimmed as a terminal launch sends it.
  if (!run.rerun || (!run.event && isSlashCommandPrompt(text.trimStart()))) {
    return text
  }
  const due = new Date(run.scheduledFor).toISOString()
  const zone = run.scheduledTimezone
    ? `Its schedule's timezone is ${run.scheduledTimezone}.`
    : "Its schedule's timezone was not recorded: if the local date matters and nothing else settles it, ask instead of guessing."
  return [
    text,
    '',
    `[Orca: this retries run ${run.rerun.originalRunId}, which was for ${due}. ${zone} Read dates such as "today" or "yesterday" in the instructions from that time, not from now.]`
  ].join('\n')
}
