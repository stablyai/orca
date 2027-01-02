import { ANTIGRAVITY_QUOTA_WORDS } from '#shared/agent-accounts/antigravity/antigravity-quota-words'
import { usageLimitResetsAt } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { AcpTurnEnding } from './acp-dialect'
import { providerResetWaitMs } from './provider-reset-wait'
import { providerUsageLimitEnding } from './provider-usage-limit-ending'

// agy's notice lines, e.g. "<warning sign> Individual quota reached. Please upgrade your
// subscription to increase your limits. Resets in 2h30m0s." or "<warning sign> 5-hour third-party
// usage limit reached. ..." The bundle must stay ASCII, so the sign is escaped. Only these leads
// are agy's: other warning prose naming quota is the model's.
const WARNING_PREFIX = '\u26a0 '
const QUOTA_NOTICE_LEAD =
  /^(?:(?:Individual|Third-party|Weekly) quota reached|(?:5-hour|Weekly) (?:third-party )?(?:(?:usage|quota) )?limit reached|(?:Third-party (?:usage|quota)|Usage|Quota) limit reached|You have exhausted your (?:quota|capacity) on this model|Your organization's prepaid balance is insufficient|Your usage limit has been reached|Your AI credits balance is too low to continue)\b/
const WEEKLY_QUOTA = /\bweekly (?:(?:third-party )?(?:(?:usage|quota) )?limit|quota) reached\b/i
// agy's lines are far shorter; a longer chunk is the model's reply.
const MAX_NOTICE_LENGTH = 2_048

/** A reply chunk that is wholly agy's notice that the account or model ran out of quota. */
export function isAntigravityQuotaNotice(text: string): boolean {
  if (text.length > MAX_NOTICE_LENGTH) {
    return false
  }
  const line = text.trim()
  return (
    line.startsWith(WARNING_PREFIX) &&
    !line.includes('\n') &&
    QUOTA_NOTICE_LEAD.test(line.slice(WARNING_PREFIX.length))
  )
}

/** Stop errors can omit the warning sign. A bare 429 or disk quota error is inconclusive. */
export function antigravityStopUsageLimit(message: string, at: number) {
  if (message.length > MAX_NOTICE_LENGTH) {
    return null
  }
  const line = message.trim()
  if (
    !QUOTA_NOTICE_LEAD.test(line) &&
    !isAntigravityQuotaNotice(line) &&
    !line.startsWith('Cloud Code Assist API error (429):')
  ) {
    return null
  }
  const quota = antigravityQuotaFailure(line, at)
  return quota ? (quota.usageLimit ?? {}) : null
}

/** A quota failure as the turn's ending: a usage limit, its relative reset made absolute against
 *  `at`, when it was observed. Undefined for words that name no quota. */
export function antigravityQuotaFailure(
  words: string,
  at: number
): Pick<AcpTurnEnding, 'stopReason' | 'usageLimit'> | undefined {
  if (!ANTIGRAVITY_QUOTA_WORDS.test(words)) {
    return undefined
  }
  const wait = providerResetWaitMs(words)
  const resetsAt = wait === undefined ? undefined : usageLimitResetsAt(Math.round(at + wait), at)
  return providerUsageLimitEnding(WEEKLY_QUOTA.test(words), resetsAt)
}
