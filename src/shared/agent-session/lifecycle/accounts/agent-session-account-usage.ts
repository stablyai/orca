import type { AgentSessionRecord } from '../agent-session-record'
import { isNativeLocalLocation } from '../../../execution-host/execution-host'
import type { ProviderRateLimits } from '../../../agent-usage/rate-limits/rate-limit-types'
import type { CodexResetCreditExpectedScope } from '../../../agent-accounts/codex/codex-reset-credit-scope'

/** Which account the chat's pinned home holds; the client owns the copy. */
export type AgentSessionUsageAccount =
  // displayName is absent from hosts older than account names.
  | { kind: 'managed'; email: string; displayName?: string }
  | { kind: 'system'; email?: string }
  | {
      kind: 'billing'
      method: 'apiKey' | 'gemini-api-key' | 'agent-platform' | 'oauth-business'
      email?: string
      displayName?: string
    }
  | { kind: 'unknown'; reason?: 'unreadable' | 'signedOut' | 'keychainLocked' }
  // An Orca-shared home may hold a different account now; only a live chat knows its email.
  | { kind: 'shared'; email?: string }

export type AgentSessionAccountUsage =
  | {
      status: 'ok'
      account: AgentSessionUsageAccount
      /** The live agent's account when it isn't `account`; older hosts never send it. */
      runningAccount?: AgentSessionUsageAccount
      rateLimits: ProviderRateLimits
      reset?: {
        available: number
        expiresAt?: number | null
        expectedScope: CodexResetCreditExpectedScope
      }
    }
  | { status: 'unsupported'; reason: 'codexVersion' | 'apiKeyAuth' }
  | { status: 'failed' }

export function supportsSessionAccountUsage(
  record: Pick<AgentSessionRecord, 'provider' | 'location'> | undefined | null
): boolean {
  return (
    (record?.provider === 'codex' ||
      record?.provider === 'claude' ||
      record?.provider === 'antigravity') &&
    isNativeLocalLocation(record.location)
  )
}
