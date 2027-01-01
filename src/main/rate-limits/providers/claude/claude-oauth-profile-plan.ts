import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { isRecord } from '#shared/validation/record'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { readClaudePlanType } from './claude-oauth-credentials'
import { requestClaudeOAuth, type ClaudeUsageAccount } from './claude-oauth-usage-request'

const OAUTH_PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile'
const PROFILE_INTERVAL_MS = 10 * 60 * 1000
const PROFILE_RETRY_MS = 60 * 1000
const ANSWER_WAIT_MS = 2000
const MAX_LOGINS = 64
const KNOWN_PLAN = /^(pro|team|enterprise|free|max(_\d+x)?)$/i

type LoginPlan = {
  credentialPlan?: string
  profilePlan?: string
  nextLookupAt: number
  lookup?: Promise<void>
}
const planByLogin = new Map<string, LoginPlan>()
// One unanswered lookup stops every read from waiting for a while, so slow accounts do not add up.
let waitAgainAt = 0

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

export const knownClaudePlan = (loginKey: string, credentialPlan: string | undefined) =>
  planByLogin.get(loginKey)?.profilePlan ?? credentialPlan

/** The credential's plan is only written at sign-in, so a lookup every ten minutes, and on a person's refresh, corrects it. A read waits briefly for a lookup under way. */
export async function readClaudePlanAndRefresh(
  loginKey: string,
  credentialPlan: string | undefined,
  token: string,
  account: ClaudeUsageAccount | undefined,
  signal: AbortSignal | undefined,
  explicit: boolean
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
  if (!login.lookup && (explicit || login.nextLookupAt <= Date.now())) {
    const entry = login
    entry.nextLookupAt = Date.now() + PROFILE_INTERVAL_MS
    entry.lookup = fetchProfilePlan(token, account, signal).then(
      (plan) => {
        entry.profilePlan = plan
        entry.lookup = undefined
      },
      () => {
        entry.nextLookupAt = signal?.aborted ? 0 : Date.now() + PROFILE_RETRY_MS
        entry.lookup = undefined
      }
    )
  }
  if (
    login.lookup &&
    waitAgainAt <= Date.now() &&
    !(await withTimeoutResult(login.lookup, ANSWER_WAIT_MS)).ok
  ) {
    waitAgainAt = Date.now() + PROFILE_RETRY_MS
  }
  return login.profilePlan ?? credentialPlan
}
