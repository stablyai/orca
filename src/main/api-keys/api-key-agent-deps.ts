/** The live wiring for api-key-agent.ts: the profile's store and record, the person, the network. */
import { rememberKnownSecretValue } from '#shared/observability/known-secret-values'
import { decideAgentSecretUse } from '../agent-secrets/agent-secret-approval'
import { browserPasswordReauthMethod } from '../browser-passwords/browser-password-reauth'
import { translateMain } from '../i18n/main-i18n'
import type { ApiKeyAgentDeps } from './api-key-agent'
import { apiKeyAuditLog, apiKeyAuditRecord } from './api-key-audit-log'
import { apiKeyStore } from './api-key-store'

/**
 * E2E only: lets `orca http --key` reach a plain-http loopback test server that is on a key's list.
 * Production bundles compile the check out, so no env var opens plain http there.
 */
export const API_KEYS_E2E_LOOPBACK_HTTP_ENV = 'ORCA_E2E_API_KEYS_LOOPBACK_HTTP'

function e2eLoopbackHttp(): boolean {
  if (import.meta.env.MODE !== 'e2e') {
    return false
  }
  return process.env[API_KEYS_E2E_LOOPBACK_HTTP_ENV] === '1'
}

export function liveApiKeyAgentDeps(): ApiKeyAgentDeps {
  return {
    store: apiKeyStore(),
    audit: {
      append: (record) => apiKeyAuditLog().append(apiKeyAuditRecord(record))
    },
    decide: (prompt) => decideAgentSecretUse(prompt, browserPasswordReauthMethod),
    translate: translateMain,
    fetch: (input, init) => globalThis.fetch(input, init),
    now: Date.now,
    allowLoopbackHttp: e2eLoopbackHttp(),
    rememberSecret: rememberKnownSecretValue
  }
}
