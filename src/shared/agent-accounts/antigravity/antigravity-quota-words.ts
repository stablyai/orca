// Words that say an Antigravity account or model ran out of quota: agy's own sentences ("Individual
// quota reached.", "Third-party quota reached.", "5-hour third-party usage limit reached.", "You
// have exhausted your quota on this model.", prepaid balance or AI credits exhaustion) and Google's
// 429 status and sentences behind them. The host reads them only in agy's failure reports; a client
// in a failure's text. Disk quotas ("disc quota exceeded") are not usage limits.
export const ANTIGRAVITY_QUOTA_WORDS =
  /(?:individual|third-party|weekly) quota reached|exhausted your (?:quota|capacity) on this model|RESOURCE_EXHAUSTED|exceeded your current quota|quota exceeded for|(?:(?:5-hour|weekly) (?:third-party )?|(?:usage|quota) )limit reached|your usage limit has been reached|prepaid balance is insufficient|AI credits balance is too low to continue/i
