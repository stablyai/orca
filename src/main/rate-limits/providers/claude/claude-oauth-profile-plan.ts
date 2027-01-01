import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { isRecord } from '#shared/validation/record'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { readClaudePlanType } from './claude-oauth-credentials'
import { requestClaudeOAuth, type ClaudeUsageAccount } from './claude-oauth-usage-request'

const OAUTH_PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile'
const WAIT_PAUSE_MS = 60 * 1000
const ANSWER_WAIT_MS = 2000
const MAX_LOGINS = 64
const KNOWN_PLAN = /^(pro|team|enterprise|free|max(_\d+x)?)$/i

type LoginPlan = {
  credentialPlan?: string
  profilePlan?: string
  heldUntil: number
  lookup?: Promise<void>
}
const planByLogin = new Map<string, LoginPlan>()
// One unanswered lookup stops every read from waiting for a while, so slow accounts do not add up.
let waitAgainAt = 0

async function fetchProfilePlan(
  login: LoginPlan,
  token: string,
  account: ClaudeUsageAccount | undefined,
  signal: AbortSignal | undefined
): Promise<void> {
  const response = await requestClaudeOAuth(OAUTH_PROFILE_URL, token, undefined, signal, account)
  if (!response.ok) {
    const retryAfter = parseUsageRetryAfterMs(response.headers.get('retry-after'))
    login.heldUntil = Date.now() + (retryAfter ?? 0)
    await cancelUnreadResponseBody(response)
    return
  }
  const data: unknown = await response.json()
  const org = isRecord(data) && isRecord(data.organization) ? data.organization : undefined
  const type = typeof org?.organization_type === 'string' ? org.organization_type.trim() : ''
  const plan = readClaudePlanType(type.replace(/^claude_/i, ''), org?.rate_limit_tier)
  login.profilePlan = plan && KNOWN_PLAN.test(plan) ? plan : undefined
}

/** Claude Code keeps the sign-in plan when it renews the token, so each fresh usage read asks again. A read waits briefly for a lookup under way. */
export async function readClaudePlanAndRefresh(
  loginKey: string,
  credentialPlan: string | undefined,
  token: string,
  account: ClaudeUsageAccount | undefined,
  signal: AbortSignal | undefined,
  freshUsage: boolean
): Promise<string | undefined> {
  let login = planByLogin.get(loginKey)
  // A credential that names another plan is newer than the last lookup.
  const unseen = !login || login.credentialPlan !== credentialPlan
  if (!login || unseen) {
    if (planByLogin.size >= MAX_LOGINS) {
      planByLogin.clear()
    }
    login = { credentialPlan, heldUntil: 0 }
    planByLogin.set(loginKey, login)
  }
  if ((unseen || freshUsage) && login.heldUntil <= Date.now()) {
    login.lookup = fetchProfilePlan(login, token, account, signal).catch(() => {})
  }
  if (
    login.lookup &&
    waitAgainAt <= Date.now() &&
    !(await withTimeoutResult(login.lookup, ANSWER_WAIT_MS)).ok
  ) {
    waitAgainAt = Date.now() + WAIT_PAUSE_MS
  }
  return login.profilePlan ?? credentialPlan
}
