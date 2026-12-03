/**
 * What agents can do with Orca's API keys: see which exist (never a value), have main send one
 * request with a key attached, and get keys into a program's environment. Each use goes through the
 * key's agent access, the rule saved logins use: `never` refuses, `allow` lets the listed verified
 * bots through up to the key's daily limit, anything else waits for a person. A request whose method
 * the key does not allow is refused before anyone is asked. Every use leaves one sealed record line.
 */
import type {
  ApiKeyAgentView,
  ApiKeyAuditRecord,
  ApiKeyEntry
} from '../../shared/api-keys/api-keys-types'
import type { ApiKeyHttpResult, ApiKeyListResult } from '../../shared/api-keys/api-key-call-types'
import { apiKeyEnvName } from '../../shared/api-keys/api-key-validation'
import { apiKeyUsesToday } from '../../shared/api-keys/api-key-use-limits'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import {
  describeAgentSecretCaller,
  lowerFirst,
  type AgentSecretDecision,
  type AgentSecretPrompt
} from '../agent-secrets/agent-secret-caller'
import {
  browserPasswordAgentAuditCaller,
  decideBrowserPasswordAgentAccess,
  type BrowserPasswordAgentBot
} from '../browser-passwords/browser-password-agent-access-rule'
import { auditApprovalOf } from '../browser-passwords/browser-password-agent-audit-record'
import type { ApiKeyStore } from './api-key-store'
import { sendApiKeyRequest, type ApiKeyHttpRequest } from './api-key-http'
import { describeApiKeyRequestTarget } from './api-key-http-rules'

export type ApiKeyAgentDeps = {
  store: Pick<ApiKeyStore, 'list' | 'value' | 'touch' | 'countUse'>
  audit: { append: (record: ApiKeyAuditRecord) => Promise<void> }
  decide: (prompt: AgentSecretPrompt) => Promise<AgentSecretDecision>
  fetch: typeof fetch
  now: () => number
  /** E2E builds only: plain http to a loopback test server on a key's list. */
  allowLoopbackHttp: boolean
  /** Values that went into a process environment, for the scrubbing Orca does on what it logs. */
  rememberSecret: (value: string) => void
}

/** Who is calling, as main knows it. The bot comes from its run's token, checked by main. */
export type ApiKeyAgentCaller = {
  rpc: RpcCallerIdentity | undefined
  agentSessionId: string | undefined
  bot: BrowserPasswordAgentBot
  /** Set when the call came through a paired device; refused for now. */
  pairedDeviceId: string | undefined
}

export const API_KEY_PAIRED_DETAIL =
  'API keys work only for the Orca CLI on this computer, not through a paired or remote Orca.'
const OFF_DETAIL = 'Agent use is off for this key (Settings > API keys).'
const COULD_NOT_ASK =
  'Orca could not ask the user (Touch ID is set up but cannot prompt right now).'

export function apiKeyAgentView(entry: ApiKeyEntry, now: number): ApiKeyAgentView {
  return {
    name: entry.name,
    service: entry.service,
    allowedHosts: [...entry.allowedHosts],
    attach:
      entry.attach.kind === 'header'
        ? { kind: 'header', header: entry.attach.header }
        : { kind: 'query', param: entry.attach.param },
    envAllowed: entry.envAllowed,
    envName: apiKeyEnvName(entry),
    allowedMethods: [...entry.allowedMethods],
    dailyLimit: entry.dailyLimit,
    usedToday: apiKeyUsesToday(entry.usage, now)
  }
}

const isHidden = (entry: ApiKeyEntry): boolean => entry.agentAccess?.mode === 'never'

export function listApiKeysForAgent(
  deps: Pick<ApiKeyAgentDeps, 'store' | 'now'>,
  caller: Pick<ApiKeyAgentCaller, 'pairedDeviceId'>
): ApiKeyListResult {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: API_KEY_PAIRED_DETAIL }
  }
  const list = deps.store.list()
  if (!list.ok) {
    return { status: 'failed', detail: 'Orca could not read its API keys.' }
  }
  return {
    status: 'ok',
    keys: list.value
      .filter((entry) => !isHidden(entry))
      .map((entry) => apiKeyAgentView(entry, deps.now()))
  }
}

export type ApiKeyApproval =
  | { allowed: true; approval: ApiKeyAuditRecord['approval'] }
  | {
      allowed: false
      approval: ApiKeyAuditRecord['approval']
      detail: string
    }

/** What a person is asked; `touchId` finishes "let <who> ...". */
export type ApiKeyUseQuestion = { touchId: string; dialogLines: string[]; title: string }

/**
 * The key's rule, then its daily limit, then a person. `never` refuses. `allow` lets the listed bots
 * through until the day's limit; past it each use asks, as `ask` always does. A use that goes ahead
 * is counted on the key here, before anything is sent, so two calls can't both take the last one.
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
    return { allowed: false, approval: 'denied', detail: OFF_DETAIL }
  }
  let overLimit: string | null = null
  if (access === 'allow') {
    const counted = deps.store.countUse(entry.id, entry.dailyLimit)
    if (counted.ok) {
      return { allowed: true, approval: 'allow-rule' }
    }
    // Why ask rather than refuse: the rule's limit ran out, not the person's say.
    overLimit =
      counted.reason === 'over-limit'
        ? `${entry.name} was used ${counted.count} times today; its daily limit without asking is ${entry.dailyLimit}.`
        : `Orca could not count today's uses of ${entry.name}.`
  }
  const who = describeAgentSecretCaller(caller.rpc, caller.agentSessionId)
  const decision = await deps.decide({
    touchIdReason: `let ${lowerFirst(who)} ${what.touchId}${overLimit ? ", past the key's daily limit" : ''}`,
    dialog: {
      type: 'question',
      buttons: ['Deny', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      title: what.title,
      message: `${what.title}`,
      detail: [
        `Who: ${who}`,
        ...what.dialogLines,
        ...(overLimit ? ['', overLimit] : []),
        '',
        'The key goes from Orca, never to the agent.'
      ].join('\n')
    }
  })
  const approval = auditApprovalOf(decision)
  if (decision.allowed) {
    // A use the person allowed counts too, with no limit: today's count stays true.
    deps.store.countUse(entry.id, null)
    return { allowed: true, approval }
  }
  return { allowed: false, approval, detail: refusalDetail(decision.reason, overLimit) }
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

export function findApiKey(
  deps: Pick<ApiKeyAgentDeps, 'store'>,
  name: string
): { ok: true; entry: ApiKeyEntry } | { ok: false; status: 'no_key' | 'failed'; detail: string } {
  const list = deps.store.list()
  if (!list.ok) {
    return {
      ok: false,
      status: 'failed',
      detail: 'Orca could not read its API keys.'
    }
  }
  const entry = list.value.find((candidate) => candidate.name === name)
  // A `never` key reads as missing too only in the list; asking for it by name says it's off.
  return entry
    ? { ok: true, entry }
    : {
        ok: false,
        status: 'no_key',
        detail: `No API key named ${name}. Run \`orca keys list\`.`
      }
}

export type ApiKeyHttpInput = Omit<ApiKeyHttpRequest, 'value' | 'entry'> & {
  key: string
}

/** `orca http --key`: checks, asks when needed, sends from main, and records one line. */
export async function callApiWithKey(
  deps: ApiKeyAgentDeps,
  caller: ApiKeyAgentCaller,
  input: ApiKeyHttpInput
): Promise<ApiKeyHttpResult> {
  const audited = browserPasswordAgentAuditCaller(caller.rpc, caller.agentSessionId, caller.bot)
  let host: string | undefined
  try {
    host = new URL(input.url).host || undefined
  } catch {
    host = undefined
  }
  const record = (
    entry: ApiKeyEntry | null,
    approval: ApiKeyAuditRecord['approval'],
    result: string
  ): Promise<void> =>
    deps.audit.append({
      at: deps.now(),
      entryId: entry?.id ?? null,
      keyName: entry?.name ?? input.key.slice(0, 64),
      caller: audited,
      action: 'key-http',
      approval,
      ...(host ? { host: host.slice(0, 256) } : {}),
      method: input.method,
      result
    })
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: API_KEY_PAIRED_DETAIL }
  }
  const found = findApiKey(deps, input.key)
  if (!found.ok) {
    await record(null, 'none', found.status)
    return { status: found.status, detail: found.detail }
  }
  const entry = found.entry
  // Checked before asking: a person is never asked about a call that can't go out.
  const preflight = await sendApiKeyRequest(deps, {
    ...input,
    entry,
    value: null
  })
  if (preflight) {
    await record(entry, 'none', preflight.status)
    return preflight
  }
  // The preflight parsed this URL. Its path shows in the confirm only, never in the record.
  const target = describeApiKeyRequestTarget(new URL(input.url))
  const approved = await approveApiKeyUse(deps, entry, caller, audited, {
    title: 'Use an API key?',
    touchId: `send ${entry.name} with ${input.method} to ${target}`,
    dialogLines: [`Key: ${entry.name} (${entry.service})`, `Request: ${input.method} ${target}`]
  })
  if (!approved.allowed) {
    await record(entry, approved.approval, 'denied')
    return { status: 'denied', detail: `${approved.detail} Nothing was sent.` }
  }
  const value = deps.store.value(entry.id)
  if (!value.ok) {
    await record(entry, approved.approval, 'no_key')
    return {
      status: 'no_key',
      detail: `Orca could not read the value of ${entry.name}.`
    }
  }
  let result: ApiKeyHttpResult
  try {
    result = (await sendApiKeyRequest(deps, {
      ...input,
      entry,
      value: value.value
    })) ?? {
      status: 'failed',
      detail: 'The request did not run.'
    }
  } catch {
    await record(entry, approved.approval, 'error')
    return { status: 'failed', detail: 'The request failed.' }
  }
  await record(
    entry,
    approved.approval,
    result.status === 'ok' ? String(result.response.status) : result.status
  )
  return result
}
