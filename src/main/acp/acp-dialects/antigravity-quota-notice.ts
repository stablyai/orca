import { ANTIGRAVITY_QUOTA_WORDS } from '#shared/agent-accounts/antigravity/antigravity-quota-words'
import { usageLimitResetsAt } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { AcpTurnEnding } from './acp-dialect'
import { providerResetWaitMs } from './provider-reset-wait'
import { providerUsageLimitEnding } from './provider-usage-limit-ending'

// agy's notice lines, e.g. "<warning sign> Individual quota reached. Please upgrade your
// subscription to increase your limits. Resets in 2h30m0s." or "<warning sign> 5-hour third-party
// usage limit reached. ..." The bundle must stay ASCII, so the sign is escaped. Only these leads
// are agy's: other warning prose naming quota is the model's.
const QUOTA_NOTICE_LEAD =
  /^\u26a0 (?:(?:Individual|Third-party|Weekly) quota reached|(?:5-hour|Weekly) (?:third-party )?(?:(?:usage|quota) )?limit reached|(?:Third-party (?:usage|quota)|Usage|Quota) limit reached|You have exhausted your (?:quota|capacity) on this model|Your organization's prepaid balance is insufficient|Your usage limit has been reached|Your AI credits balance is too low to continue)\b/
const WEEKLY_QUOTA = /\bweekly (?:(?:third-party )?(?:(?:usage|quota) )?limit|quota) reached\b/i
const SESSION_QUOTA = /\b5-hour (?:third-party )?(?:(?:usage|quota) )?limit reached\b/i
const CREDIT_BALANCE =
  /\b(?:prepaid balance is insufficient|AI credits balance is too low to continue)\b/i
// agy's lines are far shorter; a longer chunk is the model's reply.
const MAX_NOTICE_LENGTH = 2_048

/** A reply chunk that is wholly agy's notice that the account or model ran out of quota. */
export function isAntigravityQuotaNotice(text: string): boolean {
  if (text.length > MAX_NOTICE_LENGTH) {
    return false
  }
  const line = text.trim()
  return !line.includes('\n') && QUOTA_NOTICE_LEAD.test(line)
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
  const ending = providerUsageLimitEnding(WEEKLY_QUOTA.test(words), resetsAt)
  if (resetsAt !== undefined && CREDIT_BALANCE.test(words)) {
    return { stopReason: ending.stopReason, usageLimit: { window: 'credits', resetsAt } }
  }
  if (!ending.usageLimit?.window && SESSION_QUOTA.test(words)) {
    return {
      ...ending,
      usageLimit: { ...ending.usageLimit, window: 'session' as const }
    }
  }
  return ending
}
