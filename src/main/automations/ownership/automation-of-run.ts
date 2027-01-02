import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'

/**
 * The automation of a run, with the bot and result place the run was claimed with: whose run it is and
 * where it reports. An edit since then, such as a move to another bot, is for later runs. Everything that
 * settles, delivers or reports an open run looks its automation up here.
 */
export function automationOfRun<T extends Pick<Automation, 'id' | 'bot'>>(
  automations: readonly T[],
  run: Pick<AutomationRun, 'automationId' | 'bot' | 'resultsTo'>
): T | undefined {
  const automation = automations.find((entry) => entry.id === run.automationId)
  if (!automation) {
    return undefined
  }
  if (run.bot) {
    return { ...automation, bot: run.bot }
  }
  // A run from an older Orca recorded only its result place.
  return automation.bot && run.resultsTo
    ? { ...automation, bot: { ...automation.bot, resultsTo: run.resultsTo } }
    : automation
}
