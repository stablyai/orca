/**
 * Whether one use of a key goes ahead: the key's agent access rule, its daily limit, and when those
 * leave it open, a person's answer. `orca http --key` asks per request (`approveApiKeyUse`); a
 * program's grant is approved once when it is made (`approveApiKeyGrant`), and each request it then
 * sends is counted in api-key-grant-use.ts.
 */
import type { ApiKeyAuditRecord, ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
import { decideBrowserPasswordAgentAccess } from '../browser-passwords/browser-password-agent-access-rule'
import { auditApprovalOf } from '../browser-passwords/browser-password-agent-audit-record'
import type { ApiKeyAgentCaller, ApiKeyAgentDeps } from './api-key-agent'
import {
  apiKeyApprovalPrompt,
  type ApiKeyPastLimit,
  type ApiKeyUseQuestion
} from './api-key-approval-prompt'

// What the agent is told stays English, as a saved login's refusals do; the person's prompt is
// localized (api-key-approval-prompt.ts).
const OFF_DETAIL = 'Agent use is off for this key (Settings > API keys).'
// 'unavailable' covers Touch ID that cannot prompt and a dialog that failed to open alike.
const COULD_NOT_ASK = 'Orca could not ask the user right now.'

export type ApiKeyApproval =
  | { allowed: true; approval: ApiKeyAuditRecord['approval'] }
  | {
      allowed: false
      approval: ApiKeyAuditRecord['approval']
      /**
       * `daily_limit_reached` comes only from a request through a grant; `failed`, when Orca could
       * not count a use.
       */
      status: 'denied' | 'daily_limit_reached' | 'failed'
      detail: string
    }

/**
 * One request with a key: the key's rule, then its daily limit, then a person. `never` refuses.
 * `allow` lets the listed bots through until the day's limit; past it each request asks, as `ask`
 * always does. A request that goes ahead is counted on the key here, before anything is sent, so two
 * calls can't both take the last one.
 */
export async function approveApiKeyUse(
  deps: Pick<ApiKeyAgentDeps, 'decide' | 'translate' | 'store'>,
  entry: ApiKeyEntry,
  caller: ApiKeyAgentCaller,
  audited: BrowserPasswordAgentAuditCaller,
  what: ApiKeyUseQuestion
): Promise<ApiKeyApproval> {
  const access = decideBrowserPasswordAgentAccess(entry.agentAccess, audited)
  if (access === 'never') {
    return { allowed: false, approval: 'denied', status: 'denied', detail: OFF_DETAIL }
  }
  let pastLimit: ApiKeyPastLimit | null = null
  if (access === 'allow') {
    const counted = await deps.store.countUse(entry.id, 'within-limit')
    if (counted.ok) {
      return { allowed: true, approval: 'allow-rule' }
    }
    // Why ask rather than refuse: the rule's limit ran out, not the person's say.
    pastLimit =
      counted.reason === 'over-limit' ? { uses: counted.count, limit: counted.limit } : 'uncounted'
  }
  const approved = await askPerson(deps, entry, caller, what, pastLimit)
  if (!approved.allowed) {
    return approved
  }
  // A request the person allowed counts too, with no limit: today's count stays true. One that
  // can't be counted isn't sent, or later allow-rule uses could pass the limit.
  const counted = await deps.store.countUse(entry.id, 'no-limit')
  return counted.ok
    ? approved
    : {
        allowed: false,
        approval: approved.approval,
        status: 'failed',
        detail: `Orca could not count today's uses of ${entry.name}.`
      }
}

/**
 * A grant for a program (`keys run`): the key's rule, then a person; nothing is counted. Each request
 * the program then sends through the grant counts on its own (api-key-grant-use.ts).
 */
export async function approveApiKeyGrant(
  deps: Pick<ApiKeyAgentDeps, 'decide' | 'translate'>,
  entry: ApiKeyEntry,
  caller: ApiKeyAgentCaller,
  audited: BrowserPasswordAgentAuditCaller,
  what: ApiKeyUseQuestion
): Promise<ApiKeyApproval> {
  const access = decideBrowserPasswordAgentAccess(entry.agentAccess, audited)
  if (access === 'never') {
    return { allowed: false, approval: 'denied', status: 'denied', detail: OFF_DETAIL }
  }
  return access === 'allow'
    ? { allowed: true, approval: 'allow-rule' }
    : askPerson(deps, entry, caller, what, null)
}

async function askPerson(
  deps: Pick<ApiKeyAgentDeps, 'decide' | 'translate'>,
  entry: ApiKeyEntry,
  caller: ApiKeyAgentCaller,
  what: ApiKeyUseQuestion,
  pastLimit: ApiKeyPastLimit | null
): Promise<ApiKeyApproval> {
  const decision = await deps.decide(
    apiKeyApprovalPrompt(deps.translate, entry, caller, what, pastLimit)
  )
  const approval = auditApprovalOf(decision)
  return decision.allowed
    ? { allowed: true, approval }
    : {
        allowed: false,
        approval,
        status: 'denied',
        detail: refusalDetail(decision.reason, entry, pastLimit)
      }
}

function refusalDetail(
  reason: 'declined' | 'unavailable',
  entry: ApiKeyEntry,
  pastLimit: ApiKeyPastLimit | null
): string {
  const asked = reason === 'declined' ? 'The user declined.' : COULD_NOT_ASK
  if (!pastLimit) {
    return asked
  }
  if (pastLimit === 'uncounted') {
    // Why no limit advice: counting failed, so the limit may not be reached at all.
    const uncounted = `Orca could not count today's uses of ${entry.name}, so this use needed the user's OK.`
    return reason === 'declined' ? `${asked} ${uncounted}` : `${uncounted} ${COULD_NOT_ASK}`
  }
  const past = `${entry.name} was used ${pastLimit.uses} times today; its daily limit without asking is ${pastLimit.limit}. Past it, each use needs the user's OK.`
  return reason === 'declined'
    ? `${asked} ${past}`
    : `${past} ${COULD_NOT_ASK} Try again tomorrow, or ask the user to raise the limit in Settings > API keys.`
}
