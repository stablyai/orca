// Words that say an Antigravity account or model ran out of quota: agy's own sentences ("Individual
// quota reached.", "Third-party quota reached.", "5-hour third-party usage limit reached.", "You
// have exhausted your quota on this model.", prepaid balance or AI credits exhaustion) and Google's
// 429 status and sentences behind them. The host reads them only in agy's failure reports; a client
// in a failure's text. Disk quotas ("disc quota exceeded") are not usage limits.
export const ANTIGRAVITY_QUOTA_WORDS =
  /(?:individual|third-party|weekly) quota reached|exhausted your (?:quota|capacity) on this model|RESOURCE_EXHAUSTED|exceeded your current quota|quota exceeded for|(?:(?:5-hour|weekly) (?:third-party )?|(?:usage|quota) )limit reached|your usage limit has been reached|prepaid balance is insufficient|AI credits balance is too low to continue/i

// agy's own sentences can also arrive without the warning sign in a failed Stop.
export const ANTIGRAVITY_QUOTA_SENTENCE =
  /^(?:(?:Individual|Third-party|Weekly) quota reached|(?:5-hour|Weekly) (?:third-party )?(?:(?:usage|quota) )?limit reached|(?:Third-party (?:usage|quota)|Usage|Quota) limit reached|You have exhausted your (?:quota|capacity) on this model|Your organization's prepaid balance is insufficient|Your usage limit has been reached|Your AI credits balance is too low to continue)\b/

const EXECUTOR_429 =
  /^(?:(?:agent executor error: )?generating and executing: )?(?:RESOURCE_EXHAUSTED \(code 429\): |Error 429, Message: )/

const EXECUTOR_PREFIX =
  /^(?:agent executor error: )?generating and executing: (?:transport error \((?:ResourceExhausted(?:, HTTP 429)?|HTTP 429)\): )?/

// A busy Stop can quote another tool's quota or report a transient request rate limit.
export function isAntigravityModelQuotaStop(error: string): boolean {
  const line = error.replace(/^\u26a0 /, '')
  // The transport repeats the status after the message, even for transient failures.
  const message = line.replace(EXECUTOR_PREFIX, '').replace(EXECUTOR_429, '')
  return (
    (ANTIGRAVITY_QUOTA_SENTENCE.test(message) ||
      (EXECUTOR_429.test(line) &&
        /^(?:Quota exhausted for this model|You exceeded your current quota)\b/i.test(message))) &&
    !/(?:per[ _-]?minute|\/min(?:ute)?\b|\brpm\b)/i.test(line)
  )
}
