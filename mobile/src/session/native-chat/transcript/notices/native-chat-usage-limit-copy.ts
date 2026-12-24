import type { AgentSessionUsageLimit } from '../../../../../../src/shared/agent-session/failures/agent-session-usage-limit'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { mobileUsageLimitClock } from '../../../../bots/core/mobile-usage-limit-copy'

/** A reset as the card says it: "3:40 PM" today, "Mon 9:00 AM" this week. */
export function nativeChatUsageLimitClock(at: number, locale: string): string {
  return mobileUsageLimitClock(at, Date.now(), locale)
}

/** The limit as a sentence naming the agent, for the row's copy text. */
export function nativeChatUsageLimitText(
  limit: AgentSessionUsageLimit | undefined,
  agentName: string | null | undefined,
  t: Translate
): string {
  const agent = agentName || t('chat.usageLimit.theAgent', 'The agent')
  const windows = {
    session: t('chat.usageLimit.windowSession', 'session'),
    weekly: t('chat.usageLimit.windowWeekly', 'weekly'),
    weeklyModel: t('chat.usageLimit.windowWeeklyModel', 'weekly model'),
    credits: t('chat.usageLimit.windowCredits', 'extra usage')
  }
  return limit?.window
    ? t('chat.usageLimit.reachedNamed', '{{agent}} hit its {{window}} limit.', {
        agent,
        window: windows[limit.window]
      })
    : t('chat.usageLimit.reached', '{{agent}} hit its usage limit.', { agent })
}

/** The card's title: the limit alone, since the chat already names its agent. */
export function nativeChatUsageLimitTitle(
  limit: AgentSessionUsageLimit | undefined,
  t: Translate
): string {
  switch (limit?.window) {
    case 'session':
      return t('chat.usageLimit.titleSession', 'Session limit')
    case 'weekly':
      return t('chat.usageLimit.titleWeekly', 'Weekly limit')
    case 'weeklyModel':
      return t('chat.usageLimit.titleWeeklyModel', 'Weekly model limit')
    case 'credits':
      return t('chat.usageLimit.titleCredits', 'Extra usage limit')
    case undefined:
      return t('chat.usageLimit.title', 'Usage limit')
  }
}

/** The limit as something that happened, for its line or card. */
export function nativeChatUsageLimitReached(
  limit: AgentSessionUsageLimit | undefined,
  t: Translate
): string {
  switch (limit?.window) {
    case 'session':
      return t('chat.usageLimit.sessionReached', 'Session limit reached')
    case 'weekly':
      return t('chat.usageLimit.weeklyReached', 'Weekly limit reached')
    case 'weeklyModel':
      return t('chat.usageLimit.weeklyModelReached', 'Weekly model limit reached')
    case 'credits':
      return t('chat.usageLimit.creditsReached', 'Extra usage limit reached')
    case undefined:
      return t('chat.usageLimit.limitReached', 'Usage limit reached')
  }
}

/** The card's muted time: the reset Orca waits for, on the account the chat moved to when that
 *  one is out too, or "Reset" once it passed. Null when the host gave no time. */
export function nativeChatUsageLimitMeta(
  status: { at: number | undefined; passed: boolean; limitedAccount: string | undefined },
  t: Translate,
  locale: string
): string | null {
  const { at, passed, limitedAccount } = status
  if (at === undefined) {
    return null
  }
  if (passed) {
    return t('chat.usageLimit.metaReset', 'Reset')
  }
  const time = nativeChatUsageLimitClock(at, locale)
  return limitedAccount
    ? t('chat.usageLimit.metaLimitedAccount', '{{account}} · {{time}}', {
        account: limitedAccount,
        time
      })
    : t('chat.usageLimit.metaResets', 'Resets {{time}}', { time })
}
