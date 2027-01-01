import {
  ANTIGRAVITY_QUOTA_SENTENCE,
  ANTIGRAVITY_QUOTA_WORDS
} from '#shared/agent-accounts/antigravity/antigravity-quota-words'
import { usageLimitResetsAt } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { AcpTurnEnding } from './acp-dialect'
import { providerResetWaitMs } from './provider-reset-wait'
import { providerUsageLimitEnding } from './provider-usage-limit-ending'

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
    !line.includes('\n') &&
    line.startsWith('\u26a0 ') &&
    ANTIGRAVITY_QUOTA_SENTENCE.test(line.slice(2))
  )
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
