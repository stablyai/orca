/**
 * Whether one use of a key goes ahead: the key's agent access rule, its daily limit, and when those
 * leave it open, a person's answer. `orca http --key` asks per request (`approveApiKeyUse`); a
 * program's grant is approved once when it is made (`approveApiKeyGrant`), and each request it then
 * sends is counted in api-key-grant-use.ts.
 */
import type { ApiKeyAuditRecord, ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
import { describeAgentSecretCaller, untranslated } from '../agent-secrets/agent-secret-caller'
import { decideBrowserPasswordAgentAccess } from '../browser-passwords/browser-password-agent-access-rule'
import { auditApprovalOf } from '../browser-passwords/browser-password-agent-audit-record'
import type { ApiKeyAgentCaller, ApiKeyAgentDeps } from './api-key-agent'

const OFF_DETAIL = 'Agent use is off for this key (Settings > API keys).'
const COULD_NOT_ASK =
  'Orca could not ask the user (Touch ID is set up but cannot prompt right now).'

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

/** What a person is asked; `touchId` finishes "let <who> ...". */
export type ApiKeyUseQuestion = { touchId: string; dialogLines: string[]; title: string }

/**
 * One request with a key: the key's rule, then its daily limit, then a person. `never` refuses.
 * `allow` lets the listed bots through until the day's limit; past it each request asks, as `ask`
 * always does. A request that goes ahead is counted on the key here, before anything is sent, so two
 * calls can't both take the last one.
 */
export async function approveApiKeyUse(
  deps: Pick<ApiKeyAgentDeps, 'decide' | 'store'>,
  entry: ApiKeyEntry,
  caller: ApiKeyAgentCaller,
  audited: BrowserPasswordAgentAuditCaller,
  what: ApiKeyUseQuestion
): Promise<ApiKeyApproval> {
  const access = decideBrowserPasswordAgentAccess(entry.agentAccess, audited)
  if (access === 'never') {
    return { allowed: false, approval: 'denied', status: 'denied', detail: OFF_DETAIL }
  }
  let overLimit: string | null = null
  if (access === 'allow') {
    const counted = await deps.store.countUse(entry.id, entry.dailyLimit)
    if (counted.ok) {
      return { allowed: true, approval: 'allow-rule' }
    }
    // Why ask rather than refuse: the rule's limit ran out, not the person's say.
    overLimit =
      counted.reason === 'over-limit'
        ? `${entry.name} was used ${counted.count} times today; its daily limit without asking is ${entry.dailyLimit}.`
        : `Orca could not count today's uses of ${entry.name}.`
  }
  const approved = await askPerson(deps, caller, what, overLimit)
  if (!approved.allowed) {
    return approved
  }
  // A request the person allowed counts too, with no limit: today's count stays true. One that
  // can't be counted isn't sent, or later allow-rule uses could pass the limit.
  const counted = await deps.store.countUse(entry.id, null)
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
  deps: Pick<ApiKeyAgentDeps, 'decide'>,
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
    : askPerson(deps, caller, what, null)
}

async function askPerson(
  deps: Pick<ApiKeyAgentDeps, 'decide'>,
  caller: ApiKeyAgentCaller,
  what: ApiKeyUseQuestion,
  overLimit: string | null
): Promise<ApiKeyApproval> {
  // English throughout until this prompt is localized, so it never mixes languages.
  const who = describeAgentSecretCaller(
    {
      caller: caller.rpc,
      agentSessionId: caller.agentSessionId,
      botName: caller.bot.kind === 'bot' ? caller.bot.name : undefined
    },
    untranslated
  )
  const decision = await deps.decide({
    touchIdReason: `let ${who.middle} ${what.touchId}${overLimit ? ", past the key's daily limit" : ''}`,
    dialog: {
      type: 'question',
      buttons: ['Deny', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      title: what.title,
      message: `${what.title}`,
      detail: [
        `Who: ${who.start}`,
        ...what.dialogLines,
        ...(overLimit ? ['', overLimit] : []),
        '',
        'The key goes from Orca, never to the agent.'
      ].join('\n')
    }
  })
  const approval = auditApprovalOf(decision)
  return decision.allowed
    ? { allowed: true, approval }
    : {
        allowed: false,
        approval,
        status: 'denied',
        detail: refusalDetail(decision.reason, overLimit)
      }
}

function refusalDetail(reason: 'declined' | 'unavailable', overLimit: string | null): string {
  const asked = reason === 'declined' ? 'The user declined.' : COULD_NOT_ASK
  if (!overLimit) {
    return asked
  }
  const past = `${overLimit} Past it, each use needs the user's OK.`
  return reason === 'declined'
    ? `${asked} ${past}`
    : `${past} ${COULD_NOT_ASK} Try again tomorrow, or ask the user to raise the limit in Settings > API keys.`
}
