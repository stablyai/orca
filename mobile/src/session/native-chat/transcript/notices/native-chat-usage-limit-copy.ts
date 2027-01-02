import type { AgentSessionUsageLimit } from '#shared/agent-session/failures/agent-session-usage-limit'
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

/** iOS can't balance lines: keeps the last word from standing alone. */
const keepLastWordCompany = (text: string) => text.replace(/ (?=\S+$)/, '\u00A0')

/** The card's sentence once the limit has reset. */
export function nativeChatUsageLimitHasReset(
  limit: AgentSessionUsageLimit | undefined,
  agentName: string | null | undefined,
  t: Translate
): string {
  const agent = agentName || t('chat.usageLimit.theAgent', 'The agent')
  const say = (): string => {
    switch (limit?.window) {
      case 'session':
        return t('chat.usageLimit.sessionHasReset', "{{agent}}'s session limit has reset", {
          agent
        })
      case 'weekly':
        return t('chat.usageLimit.weeklyHasReset', "{{agent}}'s weekly limit has reset", { agent })
      case 'weeklyModel':
        return t(
          'chat.usageLimit.weeklyModelHasReset',
          "{{agent}}'s weekly model limit has reset",
          {
            agent
          }
        )
      case 'credits':
        return t('chat.usageLimit.creditsHasReset', "{{agent}}'s extra usage limit has reset", {
          agent
        })
      case undefined:
        return t('chat.usageLimit.limitHasReset', "{{agent}}'s limit has reset", { agent })
    }
  }
  return keepLastWordCompany(say())
}

/** The card's sentence once the chat can go on before the limit's own reset, in the computer's words:
 *  the host says only when, not whether another account or new room on this one allows it. */
export function nativeChatUsageLimitCanContinue(
  agentName: string | null | undefined,
  t: Translate
): string {
  const agent = agentName || t('chat.usageLimit.theAgent', 'The agent')
  return keepLastWordCompany(
    t('chat.usageLimit.canContinueNow', '{{agent}} can continue now', { agent })
  )
}

/** The card's muted time: the reset Orca waits for, on the account the chat moved to when that
 *  one is out too. Null once it passed, or when the host gave no time. */
export function nativeChatUsageLimitMeta(
  status: { at: number | undefined; passed: boolean; limitedAccount: string | undefined },
  t: Translate,
  locale: string
): string | null {
  const { at, passed, limitedAccount } = status
  if (at === undefined || passed) {
    return null
  }
  const time = nativeChatUsageLimitClock(at, locale)
  return limitedAccount
    ? t('chat.usageLimit.metaLimitedAccount', '{{account}} · {{time}}', {
        account: limitedAccount,
        time
      })
    : t('chat.usageLimit.metaResets', 'Resets {{time}}', { time })
}
