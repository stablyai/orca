// A pending reminder must still belong to the same rule and account when its timer fires.
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { GoogleDefaultAccount } from './google-credential-store'
import { googleRuleTargets, type GoogleRuleTarget } from './google-trigger-match'

export type GoogleTimerSources = {
  automations(): readonly Pick<Automation, 'id' | 'enabled' | 'bot' | 'on'>[]
  bots(): readonly Pick<Bot, 'id' | 'google' | 'googleAccounts'>[]
  /** Accounts signed in here that Google still accepts. */
  accounts(): string[] | Promise<string[]>
  /** Where a rule without an account listens. */
  defaultAccount(): Promise<GoogleDefaultAccount>
}

// Capture values rather than retaining a rule object that can be edited in place.
export const timerTarget = (target: GoogleRuleTarget): string =>
  JSON.stringify([
    target.automationId,
    target.botId,
    target.rule.id,
    target.account,
    target.rule.source === 'calendar'
      ? [target.rule.calendar ?? 'primary', target.rule.minutesBefore]
      : null
  ])

export async function runCurrentCalendarTimer(
  sources: GoogleTimerSources,
  expected: string,
  run: () => void | Promise<unknown>
): Promise<void> {
  try {
    const [fallback, accounts] = await Promise.all([sources.defaultAccount(), sources.accounts()])
    const targets = googleRuleTargets(sources.automations(), sources.bots(), accounts, fallback)
    if (targets.some((target) => timerTarget(target) === expected)) {
      await run()
    }
  } catch (error) {
    console.warn('[google] could not revalidate a Calendar timer', error)
  }
}
