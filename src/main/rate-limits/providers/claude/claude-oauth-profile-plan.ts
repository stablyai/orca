import { isRecord } from '#shared/validation/record'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { readClaudePlanType } from './claude-oauth-credentials'
import { requestClaudeOAuth, type ClaudeUsageAccount } from './claude-oauth-usage-request'

const OAUTH_PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile'
const PROFILE_TIMEOUT_MS = 5_000
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000
const PROFILE_RETRY_MS = 10 * 60 * 1000
const MAX_LOGINS = 64
const KNOWN_PLAN = /^(pro|team|enterprise|max(_\d+x)?)$/i

type LoginPlan = { credentialPlan?: string; profilePlan?: string; nextLookupAt: number }
const planByLogin = new Map<string, LoginPlan>()

async function fetchProfilePlan(
  token: string,
  account: ClaudeUsageAccount | undefined,
  signal: AbortSignal | undefined
): Promise<string | undefined> {
  // Timing out through the signal keeps a slow profile from pausing the account's proxy for usage.
  const response = await requestClaudeOAuth(
    OAUTH_PROFILE_URL,
    token,
    undefined,
    abortSignalWithTimeout(signal, PROFILE_TIMEOUT_MS),
    account
  )
  if (!response.ok) {
    await cancelUnreadResponseBody(response)
    throw new Error(`Claude profile request failed: ${response.status}`)
  }
  const data: unknown = await response.json()
  const org = isRecord(data) && isRecord(data.organization) ? data.organization : undefined
  const type = typeof org?.organization_type === 'string' ? org.organization_type.trim() : ''
  const plan = readClaudePlanType(type.replace(/^claude_/i, ''), org?.rate_limit_tier)
  return plan && KNOWN_PLAN.test(plan) ? plan : undefined
}

/** The credential's plan is only written at sign-in, so a daily background lookup corrects it for later reads. */
export function currentClaudePlan(
  loginKey: string,
  credentialPlan: string | undefined,
  token: string,
  account: ClaudeUsageAccount | undefined,
  signal: AbortSignal | undefined
): string | undefined {
  let login = planByLogin.get(loginKey)
  // A credential that names another plan is newer than the last lookup.
  if (!login || login.credentialPlan !== credentialPlan) {
    if (planByLogin.size >= MAX_LOGINS) {
      planByLogin.clear()
    }
    login = { credentialPlan, nextLookupAt: 0 }
    planByLogin.set(loginKey, login)
  }
  if (login.nextLookupAt <= Date.now()) {
    const entry = login
    entry.nextLookupAt = Date.now() + PROFILE_RETRY_MS
    void fetchProfilePlan(token, account, signal).then(
      (plan) => {
        entry.profilePlan = plan
        entry.nextLookupAt = Date.now() + PROFILE_TTL_MS
      },
      () => undefined
    )
  }
  return login.profilePlan ?? credentialPlan
}
