import {
  currentGoogleRuleTargets,
  isCalendarTarget,
  type CalendarRule,
  type GoogleRuleSources,
  type GoogleRuleTarget
} from './google-trigger-match'

// Per rule, account, calendar and delay: editing any of them retires the old timer.
export const timerTarget = (target: GoogleRuleTarget<CalendarRule>): string =>
  JSON.stringify([
    target.automationId,
    target.botId,
    target.rule.id,
    target.account,
    target.rule.calendar ?? 'primary',
    target.rule.minutesBefore
  ])

export async function runCurrentCalendarTimer(
  sources: GoogleRuleSources,
  expected: string,
  isPending: () => boolean,
  run: () => void | Promise<unknown>
): Promise<void> {
  if (!isPending()) {
    return
  }
  try {
    const { targets } = await currentGoogleRuleTargets(sources)
    if (
      isPending() &&
      targets.some((target) => isCalendarTarget(target) && timerTarget(target) === expected)
    ) {
      await run()
    }
  } catch (error) {
    console.warn('[google] could not revalidate a Calendar timer', error)
  }
}
