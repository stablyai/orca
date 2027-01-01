import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isRecord } from '#shared/validation/record'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { readClaudePlanType } from './claude-oauth-credentials'
import { requestClaudeOAuth, type ClaudeUsageAccount } from './claude-oauth-usage-request'

const OAUTH_PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile'
const PROFILE_INTERVAL_MS = 30 * 60 * 1000
const PROFILE_RETRY_MS = 60 * 1000
const FIRST_ANSWER_WAIT_MS = 2000
const MAX_LOGINS = 64
const KNOWN_PLAN = /^(pro|team|enterprise|max(_\d+x)?)$/i

type LoginPlan = {
  credentialPlan?: string
  profilePlan?: string
  nextLookupAt: number
  lookup?: Promise<void>
}
const planByLogin = new Map<string, LoginPlan>()

async function fetchProfilePlan(
  token: string,
  account: ClaudeUsageAccount | undefined,
  signal: AbortSignal | undefined
): Promise<string | undefined> {
  const response = await requestClaudeOAuth(OAUTH_PROFILE_URL, token, undefined, signal, account)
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

/** The credential's plan is only written at sign-in, so a lookup every half hour corrects it. A read waits briefly only while its login has no answer yet. */
export async function readClaudePlanAndRefresh(
  loginKey: string,
  credentialPlan: string | undefined,
  token: string,
  account: ClaudeUsageAccount | undefined,
  signal: AbortSignal | undefined,
  skipWait?: boolean
): Promise<string | undefined> {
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
    entry.nextLookupAt = Date.now() + PROFILE_INTERVAL_MS
    entry.lookup = fetchProfilePlan(token, account, signal).then(
      (plan) => {
        entry.profilePlan = plan
      },
      () => {
        entry.nextLookupAt = Date.now() + PROFILE_RETRY_MS
      }
    )
  }
  if (!skipWait && !login.profilePlan && login.lookup) {
    await withTimeout(login.lookup, FIRST_ANSWER_WAIT_MS, undefined)
  }
  return login.profilePlan ?? credentialPlan
}
