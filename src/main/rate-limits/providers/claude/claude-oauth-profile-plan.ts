import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { isRecord } from '#shared/validation/record'
import type { UsageReadingAccount } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { SavedAccountPlan } from '#shared/agent-usage/rate-limits/usage-readings-types'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { readingsAccountKey } from '../../readings/pending-readings-ops'
import type { UsageReadingsStore } from '../../readings/usage-readings-store'
import { readClaudePlanType } from './claude-oauth-credentials'
import { requestClaudeOAuth, type ClaudeUsageAccount } from './claude-oauth-usage-request'

const OAUTH_PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile'
const ASK_EVERY_MS = 60 * 60 * 1000
const ANSWER_WAIT_MS = 2000
const KNOWN_PLAN = /^(pro|team|enterprise|max(_\d+x)?)$/i

let store: UsageReadingsStore | null = null
// For answers that must not be written, and hosts without a readings file.
const unsaved: Record<string, SavedAccountPlan> = {}
const asking = new WeakMap<SavedAccountPlan, Promise<void>>()

export function setClaudePlanStore(next: UsageReadingsStore): void {
  store = next
}

async function askPlan(
  entry: SavedAccountPlan,
  token: string,
  account: ClaudeUsageAccount | undefined
): Promise<void> {
  const response = await requestClaudeOAuth(OAUTH_PROFILE_URL, token, undefined, undefined, account)
  if (!response.ok) {
    await cancelUnreadResponseBody(response)
    return
  }
  const data: unknown = await response.json()
  const org = isRecord(data) && isRecord(data.organization) ? data.organization : undefined
  const type = typeof org?.organization_type === 'string' ? org.organization_type.trim() : ''
  const plan = readClaudePlanType(type.replace(/^claude_/i, ''), org?.rate_limit_tier)
  entry.plan = plan && KNOWN_PLAN.test(plan) ? plan : undefined
  store?.savePlans()
}

/** Claude's answer about an account's plan, asked at most once an hour. A person's refresh, another sign-in or another stored plan name asks at once. */
export async function readClaudePlan(
  who: UsageReadingAccount | undefined,
  login: string,
  token: string,
  account: ClaudeUsageAccount | undefined,
  lasting: boolean,
  pressed?: boolean
): Promise<string | undefined> {
  const key = `${readingsAccountKey('local', 'claude', who?.accountId ?? null)}|${who ? `${who.runtime}:${who.wslDistro}` : account?.configDir}`
  const plans = store && lasting ? await store.plans() : unsaved
  let entry = plans[key]
  if (
    entry?.login !== login ||
    Math.abs(Date.now() - entry.askedAt) >= ASK_EVERY_MS ||
    (pressed && !asking.has(entry))
  ) {
    // Marked as asked before the request, so a failed or slow one is not repeated within the hour.
    entry = { login, plan: entry?.login === login ? entry.plan : undefined, askedAt: Date.now() }
    plans[key] = entry
    store?.savePlans()
    asking.set(
      entry,
      askPlan(entry, token, account)
        .catch(() => {})
        .finally(() => asking.delete(entry))
    )
  }
  // A read that arrives while the question is out waits for the same answer.
  await withTimeoutResult(Promise.resolve(asking.get(entry)), ANSWER_WAIT_MS)
  return entry.plan
}
