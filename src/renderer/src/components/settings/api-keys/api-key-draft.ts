/** The add/edit form's state, and the fields it saves. Main checks every field again. */
import type { ApiKeyEntry, ApiKeyFields } from '../../../../../shared/api-keys/api-keys-types'
import {
  GLOBAL_VAULT_SCOPE,
  type VaultScope
} from '../../../../../shared/agent-secrets/vault-scope'
import {
  API_KEY_DEFAULT_DAILY_LIMIT,
  API_KEY_DEFAULT_METHODS,
  API_KEY_HTTP_METHODS,
  type ApiKeyHttpMethod
} from '../../../../../shared/api-keys/api-key-use-limits'
import type { BrowserPasswordAgentAccess } from '../../../../../shared/browser/passwords/browser-password-agent-access'
import { savedBrowserPasswordAgentAccess } from '../browser/passwords/BrowserPasswordAgentAccessField'

export type ApiKeyDraft = {
  name: string
  service: string
  hosts: string
  attachKind: 'header' | 'query'
  header: string
  prefix: string
  param: string
  value: string
  envAllowed: boolean
  envName: string
  note: string
  methods: ApiKeyHttpMethod[]
  /** Off saves no daily limit. */
  limited: boolean
  /** As typed. */
  dailyLimit: string
  scope: VaultScope
}

export function apiKeyDraftOf(entry: ApiKeyEntry | null): ApiKeyDraft {
  return {
    name: entry?.name ?? '',
    service: entry?.service ?? '',
    hosts: entry?.allowedHosts.join('\n') ?? '',
    attachKind: entry?.attach.kind ?? 'header',
    header: entry?.attach.kind === 'header' ? entry.attach.header : 'Authorization',
    prefix: entry?.attach.kind === 'header' ? (entry.attach.prefix ?? '') : entry ? '' : 'Bearer ',
    param: entry?.attach.kind === 'query' ? entry.attach.param : '',
    value: '',
    envAllowed: entry?.envAllowed ?? false,
    envName: entry?.envName ?? '',
    note: '',
    methods: [...(entry?.allowedMethods ?? API_KEY_DEFAULT_METHODS)],
    limited: entry ? entry.dailyLimit !== null : false,
    dailyLimit: String(entry?.dailyLimit ?? API_KEY_DEFAULT_DAILY_LIMIT),
    scope: entry?.scope ?? GLOBAL_VAULT_SCOPE
  }
}

/** Methods in the fixed order, with `method` turned on or off. */
export function withApiKeyMethod(
  methods: readonly ApiKeyHttpMethod[],
  method: ApiKeyHttpMethod,
  on: boolean
): ApiKeyHttpMethod[] {
  return API_KEY_HTTP_METHODS.filter((candidate) =>
    candidate === method ? on : methods.includes(candidate)
  )
}

function dailyLimitOf(draft: ApiKeyDraft): number | null {
  if (!draft.limited) {
    return null
  }
  const text = draft.dailyLimit.trim()
  // Anything but digits is sent as NaN so main names the field, rather than saving a guess.
  return /^\d+$/.test(text) ? Number(text) : Number.NaN
}

export function apiKeyFieldsOf(
  draft: ApiKeyDraft,
  access: BrowserPasswordAgentAccess
): ApiKeyFields {
  return {
    name: draft.name,
    service: draft.service,
    allowedHosts: draft.hosts
      .split(/[\s,]+/)
      .map((host) => host.trim())
      .filter(Boolean),
    attach:
      draft.attachKind === 'header'
        ? {
            kind: 'header',
            header: draft.header,
            ...(draft.prefix ? { prefix: draft.prefix } : {})
          }
        : { kind: 'query', param: draft.param },
    envAllowed: draft.envAllowed,
    ...(draft.envName.trim() ? { envName: draft.envName.trim() } : {}),
    agentAccess: savedBrowserPasswordAgentAccess(access),
    allowedMethods: [...draft.methods],
    dailyLimit: dailyLimitOf(draft),
    ...(draft.scope.kind !== 'global' ? { scope: draft.scope } : {})
  }
}
