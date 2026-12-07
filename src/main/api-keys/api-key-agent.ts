/**
 * What agents can do with Orca's API keys: see which exist (never a value), and have main send a
 * request with a key attached, one at a time or through a grant's gateway address (api-key-env.ts).
 * Each use goes through the key's agent access, the rule saved logins use: `never` refuses, `allow`
 * lets the listed verified bots through up to the key's daily limit, anything else waits for a
 * person. A request whose method the key does not allow is refused before anyone is asked. Every
 * request leaves one sealed record line, and an approved one a `started` line before it, on disk
 * before the key's value is read. When that line can't be written nothing is sent.
 */
import type {
  ApiKeyAgentView,
  ApiKeyAuditRecord,
  ApiKeyEntry,
  ApiKeyEnvLaunch
} from '../../shared/api-keys/api-keys-types'
import type { ApiKeyHttpResult, ApiKeyListResult } from '../../shared/api-keys/api-key-call-types'
import { apiKeyEnvName } from '../../shared/api-keys/api-key-validation'
import { apiKeyUsesToday } from '../../shared/api-keys/api-key-use-limits'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type {
  AgentSecretDecision,
  AgentSecretPrompt,
  AgentSecretTranslate
} from '../agent-secrets/agent-secret-caller'
import {
  SEALED_AUDIT_STARTED,
  newSealedAuditUseId,
  recordBeforeUse
} from '../agent-secrets/sealed-audit-log'
import {
  browserPasswordAgentAuditCaller,
  decideBrowserPasswordAgentAccess,
  type BrowserPasswordAgentBot
} from '../browser-passwords/browser-password-agent-access-rule'
import { approveApiKeyUse, type ApiKeyApproval } from './api-key-approval'
import type { ApiKeyStore } from './api-key-store'
import { sendApiKeyRequest, type ApiKeyHttpRequest } from './api-key-http'
import { describeApiKeyRequestTarget } from './api-key-http-rules'

export type ApiKeyAgentDeps = {
  store: Pick<ApiKeyStore, 'list' | 'valueWithEntry' | 'touch' | 'countUse'>
  /** True once the line is on disk; a use waits for its `started` line to be. */
  audit: { append: (record: ApiKeyAuditRecord) => Promise<boolean> }
  decide: (prompt: AgentSecretPrompt) => Promise<AgentSecretDecision>
  /** The catalog lookup for the person's prompt (translateMain in the app). */
  translate: AgentSecretTranslate
  fetch: typeof fetch
  now: () => number
  /** E2E builds only: plain http to a loopback test server on a key's list. */
  allowLoopbackHttp: boolean
  /** Each value main attaches to a request, for the scrubbing Orca does on what it logs. */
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

export const API_KEY_NOT_RECORDED_DETAIL =
  'Orca could not record this use, so it did not send the request. Ask the user to check that Orca can write to its data folder.'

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
    usedToday: apiKeyUsesToday(entry.usage, now),
    ...(entry.scope && entry.scope.kind !== 'global' ? { scope: entry.scope } : {})
  }
}

const isHidden = (entry: ApiKeyEntry): boolean => entry.agentAccess?.mode === 'never'

export async function listApiKeysForAgent(
  deps: Pick<ApiKeyAgentDeps, 'store' | 'now'>,
  caller: Pick<ApiKeyAgentCaller, 'pairedDeviceId'>
): Promise<ApiKeyListResult> {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: API_KEY_PAIRED_DETAIL }
  }
  const list = await deps.store.list()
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

export async function findApiKey(
  deps: Pick<ApiKeyAgentDeps, 'store'>,
  name: string
): Promise<
  { ok: true; entry: ApiKeyEntry } | { ok: false; status: 'no_key' | 'failed'; detail: string }
> {
  const list = await deps.store.list()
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

export type ApiKeyRequestInput = Omit<ApiKeyHttpRequest, 'value' | 'entry'>

export type ApiKeyHttpInput = ApiKeyRequestInput & { key: string }

/** How one request's use of a key is approved, and the grant it came through, if any. */
export type ApiKeyUse = {
  /**
   * The key's rule and a person's answer for this request, or a live grant's standing approval.
   * `target` is the request as a confirm shows it: path and query names, no query values.
   */
  approve: (target: string) => Promise<ApiKeyApproval>
  /**
   * Asked again on the key as it is after its value is read, right before the send: why this use
   * may no longer go out, or null. The read waits behind any Settings save, and a grant can end.
   */
  recheck: (current: ApiKeyEntry, approval: ApiKeyAuditRecord['approval']) => string | null
  grant?: { launch: ApiKeyEnvLaunch; program?: string }
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host || undefined
  } catch {
    return undefined
  }
}

type KeyHttpRecord = (
  entry: ApiKeyEntry | null,
  approval: ApiKeyAuditRecord['approval'],
  result: string
) => Promise<boolean>

/** One request's record lines; `started` gives the use its id, which the result line then carries. */
function auditKeyHttp(
  deps: Pick<ApiKeyAgentDeps, 'audit' | 'now'>,
  audited: BrowserPasswordAgentAuditCaller,
  input: Pick<ApiKeyRequestInput, 'url' | 'method'> & { keyName: string; use?: ApiKeyUse }
): {
  record: KeyHttpRecord
  started: (entry: ApiKeyEntry, approval: ApiKeyAuditRecord['approval']) => ApiKeyAuditRecord
} {
  const host = hostOf(input.url)
  let useId: string | undefined
  const line = (
    entry: ApiKeyEntry | null,
    approval: ApiKeyAuditRecord['approval'],
    result: string
  ): ApiKeyAuditRecord => ({
    at: deps.now(),
    entryId: entry?.id ?? null,
    keyName: entry?.name ?? input.keyName.slice(0, 64),
    caller: audited,
    action: 'key-http',
    approval,
    ...(host ? { host: host.slice(0, 256) } : {}),
    // The record's reader takes up to 256 characters; a longer name is refused before it's sent.
    method: input.method.slice(0, 256),
    ...(input.use?.grant ? { launch: input.use.grant.launch } : {}),
    ...(input.use?.grant?.program ? { program: input.use.grant.program } : {}),
    ...(useId ? { useId } : {}),
    result
  })
  return {
    record: (entry, approval, result) => deps.audit.append(line(entry, approval, result)),
    started: (entry, approval) => {
      useId = newSealedAuditUseId()
      return line(entry, approval, SEALED_AUDIT_STARTED)
    }
  }
}

/** Whether two copies of a key send it the same way: same hosts, methods and slot. */
function sameDelivery(before: ApiKeyEntry, now: ApiKeyEntry): boolean {
  const delivery = (entry: ApiKeyEntry): string =>
    JSON.stringify([
      entry.allowedHosts,
      entry.allowedMethods,
      entry.attach.kind,
      entry.attach.kind === 'header'
        ? [entry.attach.header, entry.attach.prefix ?? '']
        : entry.attach.param
    ])
  return delivery(before) === delivery(now)
}

/**
 * The one path every request with a key takes, from `orca http --key` and from the gateway alike:
 * the checks, the approval, a `started` line on disk, the value, the send from main, and its result.
 */
export async function sendWithApiKey(
  deps: ApiKeyAgentDeps,
  entry: ApiKeyEntry,
  audited: BrowserPasswordAgentAuditCaller,
  input: ApiKeyRequestInput,
  use: ApiKeyUse
): Promise<ApiKeyHttpResult> {
  const audit = auditKeyHttp(deps, audited, { ...input, keyName: entry.name, use })
  // Checked before asking: a person is never asked about a call that can't go out.
  const preflight = await sendApiKeyRequest(deps, { ...input, entry, value: null })
  if (preflight) {
    await audit.record(entry, 'none', preflight.status)
    return preflight
  }
  // The preflight parsed this URL. Its path shows in a confirm only, never in the record.
  const approved = await use.approve(describeApiKeyRequestTarget(new URL(input.url)))
  if (!approved.allowed) {
    await audit.record(entry, approved.approval, approved.status)
    return { status: approved.status, detail: `${approved.detail} Nothing was sent.` }
  }
  const used = await recordBeforeUse(
    (line) => deps.audit.append(line),
    [audit.started(entry, approved.approval)],
    () => sendApproved(deps, entry, input, use, approved.approval, audit.record)
  )
  if (used.recorded) {
    return used.value
  }
  await audit.record(entry, approved.approval, 'failed')
  return { status: 'failed', detail: API_KEY_NOT_RECORDED_DETAIL }
}

/** After the `started` line: reads the value, checks the key again, sends, and records the result. */
async function sendApproved(
  deps: ApiKeyAgentDeps,
  entry: ApiKeyEntry,
  input: ApiKeyRequestInput,
  use: ApiKeyUse,
  approval: ApiKeyAuditRecord['approval'],
  record: KeyHttpRecord
): Promise<ApiKeyHttpResult> {
  const current = await deps.store.valueWithEntry(entry.id)
  if (!current.ok) {
    await record(entry, approval, 'no_key')
    return {
      status: 'no_key',
      detail: `Orca could not read the value of ${entry.name}.`
    }
  }
  // Why: the hosts, methods and slot were checked, and the request built, on the key as it was
  // before the wait; an edit since then must not send the new value or the old hosts.
  if (!sameDelivery(entry, current.value.entry)) {
    await record(entry, approval, 'denied')
    return {
      status: 'denied',
      detail: `The user changed ${entry.name} in Settings > API keys while this request waited. Nothing was sent; run it again.`
    }
  }
  const refused = use.recheck(current.value.entry, approval)
  if (refused !== null) {
    await record(entry, approval, 'denied')
    return { status: 'denied', detail: `${refused} Nothing was sent.` }
  }
  const value = current.value.value
  // Main's own logs scrub it, should anything here ever print the request.
  deps.rememberSecret(value)
  let result: ApiKeyHttpResult
  try {
    result = (await sendApiKeyRequest(deps, { ...input, entry, value })) ?? {
      status: 'failed',
      detail: 'The request did not run.'
    }
  } catch {
    await record(entry, approval, 'error')
    return { status: 'failed', detail: 'The request failed.' }
  }
  await record(
    entry,
    approval,
    result.status === 'ok' ? String(result.response.status) : result.status
  )
  return result
}

/** `orca http --key`: checks, asks when needed, sends from main, and records it. */
export async function callApiWithKey(
  deps: ApiKeyAgentDeps,
  caller: ApiKeyAgentCaller,
  input: ApiKeyHttpInput
): Promise<ApiKeyHttpResult> {
  const audited = browserPasswordAgentAuditCaller(caller.rpc, caller.agentSessionId, caller.bot)
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: API_KEY_PAIRED_DETAIL }
  }
  const { key, ...request } = input
  const found = await findApiKey(deps, key)
  if (!found.ok) {
    await auditKeyHttp(deps, audited, { ...request, keyName: key }).record(
      null,
      'none',
      found.status
    )
    return { status: found.status, detail: found.detail }
  }
  const entry = found.entry
  return sendWithApiKey(deps, entry, audited, request, {
    approve: (target) =>
      approveApiKeyUse(deps, entry, caller, audited, {
        kind: 'request',
        method: request.method,
        target
      }),
    // A rule's OK holds while the rule still lets this caller through; a person's, until never.
    recheck: (current, approval) => {
      const access = decideBrowserPasswordAgentAccess(current.agentAccess, audited)
      return (approval === 'allow-rule' ? access === 'allow' : access !== 'never')
        ? null
        : `The user changed who may use ${entry.name} in Settings > API keys while this request waited.`
    }
  })
}
